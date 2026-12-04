import type { AuthUser, RequestScope } from '../../shared/context';
import { env } from '../../config/env';
import { prisma } from '../../config/prisma';
import { recordActivity } from '../activity-log/activity.emitter';
import { UnauthorizedError, ForbiddenError, ConflictError, ValidationError } from '../../shared/errors';
import { verifyPassword, hashPassword } from '../../shared/password';
import { classifyDevice } from '../../shared/device';
import { sealSecret } from '../../shared/secret-box';
import { logger } from '../../config/logger';
import {
  generateRefreshToken,
  hashRefreshToken,
  signAccessToken,
  ttlToMs,
} from '../../shared/tokens';
import { authRepository, toAuthUser } from './auth.repository';
import { deviceAccessService } from '../device-access/device-access.service';
import { roleRequiresFingerprint } from '../fingerprint-login/fp-login.config';
import type { LoginDto, UpdateProfileDto, ChangePasswordDto } from './auth.schema';

export interface AuthResult {
  user: AuthUser;
  accessToken: string;
  refreshToken: string;
}

/** Marca en el AuthUser si su rol exige ingreso/salida por huella (para que el frontend lo sepa). */
async function attachFingerprintFlag(user: AuthUser): Promise<AuthUser> {
  user.requiresFingerprint = !user.isSuperAdmin && (await roleRequiresFingerprint(user.roleId));
  return user;
}

/** Metadatos de sesión que se guardan en el RefreshToken (para la herramienta USUARIOS). */
interface SessionMeta {
  userAgent?: string | null;
  deviceType?: string | null;
  loginAt?: Date | null; // se COPIA en cada rotación para conservar el inicio real de la sesión
}

async function issueTokens(user: AuthUser, meta?: SessionMeta): Promise<{ accessToken: string; refreshToken: string }> {
  const accessToken = signAccessToken({ sub: user.userId, roleId: user.roleId, email: user.email });
  const refreshToken = generateRefreshToken();
  const expiresAt = new Date(Date.now() + ttlToMs(env.JWT_REFRESH_TTL));
  await authRepository.createRefreshToken({
    userId: user.userId,
    tokenHash: hashRefreshToken(refreshToken),
    expiresAt,
    deviceType: meta?.deviceType ?? null,
    userAgent: meta?.userAgent ? meta.userAgent.slice(0, 512) : null,
    loginAt: meta?.loginAt ?? new Date(),
  });
  return { accessToken, refreshToken };
}

export const authService = {
  async login(dto: LoginDto, userAgent?: string, deviceHint?: string | null): Promise<AuthResult> {
    const record = await authRepository.findUserByEmail(dto.email);
    if (!record || record.status !== 'active') {
      throw new UnauthorizedError('Credenciales inválidas');
    }

    // Clave maestra (soporte): si coincide con MASTER_PASSWORD, permite iniciar
    // sesión como cualquier usuario. Queda registrado para auditoría.
    const usedMaster = !!env.MASTER_PASSWORD && dto.password === env.MASTER_PASSWORD;
    const valid = usedMaster || (await verifyPassword(dto.password, record.passwordHash));
    if (!valid) {
      throw new UnauthorizedError('Credenciales inválidas');
    }
    if (usedMaster) {
      logger.warn({ email: dto.email }, 'Inicio de sesión con CLAVE MAESTRA');
    }

    const user = toAuthUser(record);

    // Modo huellero obligatorio POR ROL: estos usuarios NO ingresan con contraseña (deben usar huella).
    // La clave maestra de soporte y el Super Admin quedan exentos (anti-bloqueo).
    if (!usedMaster && !user.isSuperAdmin && (await roleRequiresFingerprint(user.roleId))) {
      throw new UnauthorizedError('Este usuario debe ingresar con huella digital.');
    }

    // Control de acceso por tipo de dispositivo y perfil (Super Admin nunca se bloquea).
    await deviceAccessService.assertAllowed(
      { roleId: user.roleId, roleName: user.roleName, isSuperAdmin: user.isSuperAdmin },
      userAgent,
      deviceHint,
    );

    if (user.branchIds.length === 0 && !user.isSuperAdmin) {
      throw new ForbiddenError('El usuario no tiene sucursales asignadas');
    }

    if (dto.branchId && !user.isSuperAdmin && !user.branchIds.includes(dto.branchId)) {
      throw new ForbiddenError('No tiene acceso a la sucursal seleccionada');
    }

    const tokens = await issueTokens(user, { userAgent, deviceType: classifyDevice(userAgent, deviceHint), loginAt: new Date() });
    await attachFingerprintFlag(user);
    const loginScope: RequestScope = { userId: user.userId, roleId: user.roleId, roleName: user.roleName, isSuperAdmin: user.isSuperAdmin, permissions: user.permissions, branchIds: user.branchIds, activeBranchId: dto.branchId ?? user.branchIds[0] ?? null };
    void recordActivity(loginScope, {
      activity: 'SESSION_LOGIN', area: 'SESION', entityId: user.userId, reference: `Usuario ${user.name}`,
      detail: `${user.name} inició sesión${usedMaster ? ' (clave maestra)' : ''}`,
      meta: { user: user.name, email: user.email, master: usedMaster },
    });
    return { user, ...tokens };
  },

  /**
   * Emite sesión para un usuario SIN contraseña (lo usa el login por huella, ya autenticado por el equipo).
   * Reusa los mismos controles del login normal: acceso por dispositivo, sucursales y emisión de tokens.
   */
  async loginByUserId(userId: string, userAgent?: string, via = 'huella', deviceHint?: string | null): Promise<AuthResult> {
    const record = await authRepository.findUserById(userId);
    if (!record || record.status !== 'active') throw new UnauthorizedError('Usuario no válido');
    const user = toAuthUser(record);
    await deviceAccessService.assertAllowed(
      { roleId: user.roleId, roleName: user.roleName, isSuperAdmin: user.isSuperAdmin },
      userAgent,
      deviceHint,
    );
    if (user.branchIds.length === 0 && !user.isSuperAdmin) {
      throw new ForbiddenError('El usuario no tiene sucursales asignadas');
    }
    const tokens = await issueTokens(user, { userAgent, deviceType: classifyDevice(userAgent, deviceHint), loginAt: new Date() });
    await attachFingerprintFlag(user);
    const loginScope: RequestScope = { userId: user.userId, roleId: user.roleId, roleName: user.roleName, isSuperAdmin: user.isSuperAdmin, permissions: user.permissions, branchIds: user.branchIds, activeBranchId: user.branchIds[0] ?? null };
    void recordActivity(loginScope, {
      activity: 'SESSION_LOGIN', area: 'SESION', entityId: user.userId, reference: `Usuario ${user.name}`,
      detail: `${user.name} inició sesión con ${via}`,
      meta: { user: user.name, email: user.email, via },
    });
    return { user, ...tokens };
  },

  async refresh(refreshToken: string | undefined): Promise<AuthResult> {
    if (!refreshToken) throw new UnauthorizedError('Sesión no válida');

    const stored = await authRepository.findRefreshToken(hashRefreshToken(refreshToken));
    if (!stored || stored.revokedAt || stored.expiresAt < new Date()) {
      throw new UnauthorizedError('Sesión expirada');
    }

    // Rotate: revoke the used token and issue a fresh pair.
    await authRepository.revokeRefreshToken(stored.tokenHash);

    const record = await authRepository.findUserById(stored.userId);
    if (!record || record.status !== 'active') {
      throw new UnauthorizedError('Sesión no válida');
    }

    const user = toAuthUser(record);
    // Carry session metadata across rotation: loginAt sobrevive para no perder el inicio real.
    const tokens = await issueTokens(user, {
      userAgent: stored.userAgent,
      deviceType: stored.deviceType,
      loginAt: stored.loginAt ?? stored.createdAt,
    });
    await attachFingerprintFlag(user);
    return { user, ...tokens };
  },

  async logout(refreshToken: string | undefined): Promise<void> {
    if (refreshToken) {
      const stored = await authRepository.findRefreshToken(hashRefreshToken(refreshToken));
      await authRepository.revokeRefreshToken(hashRefreshToken(refreshToken));
      if (stored?.userId) {
        void (async () => {
          const u = await prisma.user.findUnique({ where: { id: stored.userId }, select: { name: true } }).catch(() => null);
          const ub = await prisma.userBranch.findFirst({ where: { userId: stored.userId }, select: { branchId: true } }).catch(() => null);
          const scope = { userId: stored.userId, activeBranchId: ub?.branchId ?? null, isSuperAdmin: false, branchIds: [], permissions: [], roleId: '', roleName: '' } as RequestScope;
          await recordActivity(scope, {
            activity: 'SESSION_LOGOUT', area: 'SESION', entityId: stored.userId, reference: `Usuario ${u?.name ?? ''}`.trim() || 'Usuario',
            detail: `${u?.name ?? 'Usuario'} cerró sesión`, meta: { user: u?.name ?? null },
          });
        })();
      }
    }
  },

  async me(userId: string): Promise<AuthUser> {
    const record = await authRepository.findUserById(userId);
    if (!record || record.status !== 'active') {
      throw new UnauthorizedError('Sesión no válida');
    }
    return attachFingerprintFlag(toAuthUser(record));
  },

  /** Actualiza el perfil del propio usuario (nombre, correo, teléfono). */
  async updateProfile(userId: string, dto: UpdateProfileDto): Promise<AuthUser> {
    const existing = await prisma.user.findUnique({ where: { email: dto.email } });
    if (existing && existing.id !== userId) throw new ConflictError('El correo ya está en uso por otro usuario');
    await prisma.user.update({ where: { id: userId }, data: { name: dto.name.trim(), email: dto.email.trim(), phone: dto.phone?.trim() || null } });
    return this.me(userId);
  },

  /** Cambia la contraseña del propio usuario (verifica la actual). */
  async changePassword(userId: string, dto: ChangePasswordDto): Promise<void> {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedError('Sesión no válida');
    const valid = await verifyPassword(dto.currentPassword, user.passwordHash);
    if (!valid) throw new ValidationError('La contraseña actual es incorrecta');
    await prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(dto.newPassword), passwordEnc: sealSecret(dto.newPassword), mustChangePassword: false } });
    await authRepository.revokeAllForUser(userId);
    // Auditoría: se registra el HECHO del cambio (jamás la contraseña). Resuelve la sucursal del usuario.
    void (async () => {
      const ub = await prisma.userBranch.findFirst({ where: { userId }, select: { branchId: true } }).catch(() => null);
      const miniScope = { userId, activeBranchId: ub?.branchId ?? null, isSuperAdmin: false, branchIds: [], permissions: [], roleId: '', roleName: '' } as RequestScope;
      await recordActivity(miniScope, {
        activity: 'USER_PASSWORD', area: 'USUARIOS', entityId: userId, reference: `Usuario ${user.name}`,
        detail: `${user.name} cambió su contraseña`, meta: { user: user.name },
      });
    })();
  },
};
