import React, { useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import './ShopQrPanel.css';

export default function ShopQrPanel({ shopId, shop }) {
  const qrWrapperRef = useRef(null);
  const [copied, setCopied] = useState(false);

  const activeShopId = shopId || shop?.id || 'shop-ramanagara-01';
  const shopCode = shop?.code || 'FPS-RMG-01';
  const shopName = shop?.name || 'Service Centre';
  const serviceHours = shop?.service_hours || '08:00-13:00, 16:00-20:00';

  const baseUrl = (import.meta.env.VITE_PUBLIC_APP_URL || window.location.origin).replace(/\/+$/, '');
  const virtualQrUrl = `${baseUrl}/?shopId=${encodeURIComponent(activeShopId)}&new=1`;


  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(virtualQrUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Copy this shop queue link:', virtualQrUrl);
    }
  };

  const handleDownloadSvg = () => {
    const svg = qrWrapperRef.current?.querySelector('svg');
    if (!svg) return;
    const blob = new Blob([svg.outerHTML], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${shopCode}-virtual-qr.svg`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="polaris-card polaris-section-card" style={{ textAlign: 'center' }} ref={qrWrapperRef}>
      <span className="polaris-card-title">Virtual QR code — {shopCode}</span>
      <p className="polaris-muted">
        {shopName} | Hours: {serviceHours}
      </p>

      <div style={{ margin: '14px auto', display: 'inline-block', padding: '12px', background: '#ffffff', border: '1px solid #e3e3e3', borderRadius: '10px' }}>
        <QRCodeSVG value={virtualQrUrl} size={184} includeMargin />
      </div>

      <p className="polaris-muted" style={{ wordBreak: 'break-all' }}>
        {virtualQrUrl}
      </p>

      <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap', marginTop: '10px' }}>
        <button type="button" className="polaris-btn-primary" onClick={handleCopyLink}>
          {copied ? 'Link copied' : 'Copy link'}
        </button>
        <button type="button" className="polaris-btn-secondary" onClick={handleDownloadSvg}>
          Download QR (SVG)
        </button>
        <button type="button" className="polaris-btn-secondary" onClick={() => window.print()}>
          Print poster
        </button>
      </div>
    </div>
  );
}
