export interface PendingFile {
  name: string;
  mime: string;
  data: string; // data URL
  size: number;
  isImage: boolean;
}

/** Lee un archivo como data URL; las fotos grandes se reducen (máx. 1600 px, JPEG 80 %). */
export async function readFile(file: File): Promise<PendingFile> {
  const asDataUrl = (blob: Blob) =>
    new Promise<string>((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result));
      r.onerror = () => rej(new Error('No se pudo leer el archivo.'));
      r.readAsDataURL(blob);
    });
  const isImage = file.type.startsWith('image/');
  if (isImage && file.size > 900 * 1024) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((res, rej) => {
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = () => rej(new Error('Imagen no válida.'));
        i.src = url;
      });
      const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.8));
      if (blob) {
        const name = file.name.replace(/\.[a-z0-9]+$/i, '') + '.jpg';
        return { name, mime: 'image/jpeg', data: await asDataUrl(blob), size: blob.size, isImage: true };
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return { name: file.name, mime: file.type, data: await asDataUrl(file), size: file.size, isImage };
}
