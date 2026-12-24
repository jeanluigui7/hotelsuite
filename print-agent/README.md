# RIZZOS Print Bridge (puente de impresión)

Programa pequeño que se instala en la **PC de recepción** y queda siempre activo. Recibe del PMS los
tickets a imprimir y los envía a la ticketera **sin diálogos y sin tener ninguna pantalla abierta**.
Cualquier PC o tablet del hotel puede mandar a imprimir: el PMS encola y el puente imprime.

- Probado con **Epson TM-T20III** (80 mm, ESC/POS). Sirve para cualquier ticketera ESC/POS.
- Se conecta **hacia afuera** al PMS por HTTPS: no hay que abrir puertos ni tocar el router.
- Arranca con Windows **antes de iniciar sesión** y se relanza solo si se detiene (máx. 1 minuto).
- Si la PC estuvo apagada, al encender imprime lo que quedó en cola. No imprime dos veces el mismo ticket.

## Requisitos

1. Windows 10 u 11 en la PC de recepción, encendida durante la operación y con internet.
2. **Node.js LTS** (18 o superior) instalado: https://nodejs.org
3. La ticketera instalada en Windows **para todos los usuarios** (driver de Epson o "Generic / Text Only").
   - USB: instale el driver *EPSON Advanced Printer Driver* (APD). La impresora suele llamarse `EPSON TM-T20III Receipt`.
   - Red (modelo Ethernet): puede usarla instalada en Windows o directamente como `tcp://IP:9100`
     (reserve una IP fija para la impresora en el router).

## Instalación (5 minutos)

1. En el PMS: **Configuraciones › Tickets › Impresión › Agregar puente**. Copie el token (se muestra una sola vez).
2. Copie esta carpeta `print-agent` a la PC, por ejemplo en `C:\RIZZOS\print-agent`.
3. Abra **PowerShell como Administrador** en esa carpeta y ejecute (cambie token e impresora):

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install.ps1 -Token "rpa_..." -Printer "EPSON TM-T20III Receipt"
   ```

4. En el PMS el puente aparece **En línea** y muestra las impresoras del equipo. Pulse **Imprimir prueba**.

¿No sabe el nombre exacto de la impresora? Ejecute `node rizzos-print-agent.js --list`.
Prueba local sin servidor: `node rizzos-print-agent.js --test "EPSON TM-T20III Receipt"`.

## Diagnóstico

- Estado local: abra http://127.0.0.1:17811/status en la PC de recepción.
- Registro: `logs\agent.log`.
- La impresora predeterminada se puede cambiar desde el PMS sin tocar la PC.
- Si se pierde o filtra el token: **Nuevo token** en el PMS y vuelva a ejecutar `install.ps1 -Token "..."`.

## Desinstalar

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```

## Archivos

| Archivo | Para qué |
|---|---|
| `rizzos-print-agent.js` | El puente (Node, sin dependencias). |
| `print-worker.ps1` | Proceso persistente que envía los bytes a la cola de Windows en modo RAW. |
| `install.ps1` / `uninstall.ps1` | Registra / elimina la tarea programada «RIZZOS Print Bridge» (cuenta SYSTEM). |
| `config.example.json` | Ejemplo de configuración (`install.ps1` genera `config.json`, legible solo por administradores). |
