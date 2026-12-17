import { useEffect, useState } from 'react'
import QRCode from 'qrcode'

export function QrPanel({
  url,
  size = 560,
  className = 'sp-qr-img'
}: {
  url: string
  size?: number
  className?: string
}): React.JSX.Element {
  const [dataUrl, setDataUrl] = useState('')

  useEffect(() => {
    let alive = true
    if (!url) {
      setDataUrl('')
      return
    }
    QRCode.toDataURL(url, {
      width: size,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#ffffff' }
    })
      .then((value) => {
        if (alive) setDataUrl(value)
      })
      .catch(() => {
        if (alive) setDataUrl('')
      })
    return () => {
      alive = false
    }
  }, [url, size])

  if (!dataUrl) {
    return <div className={`${className} sp-qr-placeholder`}>QR</div>
  }
  return <img className={className} src={dataUrl} alt="QR-Code zum Beitritt" draggable={false} />
}
