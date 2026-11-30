// Entrega un archivo al usuario (copias, CSV, zip de fotos…).
// En la app instalada en Android un enlace de descarga a veces no hace nada,
// así que allí se intenta primero la hoja de compartir (Drive, WhatsApp…).
// La URL temporal no se revoca enseguida: hacerlo justo tras el clic cancela
// la descarga en Android.
export async function entregarArchivo(nombre, contenido, tipo) {
  const file = new File([contenido], nombre, { type: tipo })
  if (/Android/i.test(navigator.userAgent) && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: nombre })
      return 'compartido'
    } catch (e) {
      if (e.name === 'AbortError') return 'cancelado'
      // NotAllowedError (se tardó demasiado en preparar el archivo) → descarga
    }
  }
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = nombre
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return 'descargado'
}
