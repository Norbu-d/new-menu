import { useEffect, useRef, useState } from "react";
import { Html5QrcodeScanner } from "html5-qrcode";

export default function QRScanner() {
  const [error, setError] = useState(null);
  const scannerRef = useRef(null);

  useEffect(() => {
    const scanner = new Html5QrcodeScanner("qr-reader", {
      fps: 10,
      qrbox: { width: 250, height: 250 },
      rememberLastUsedCamera: true,
    }, false);

    scannerRef.current = scanner;

    scanner.render(
      (decodedText) => {
        // Parse table number: supports "?table=3", "table=3", full URL, or plain "3"
        let tableNumber = decodedText.trim();
        const urlMatch = tableNumber.match(/[?&]table=([^&]+)/i);
        const plainMatch = tableNumber.match(/^table[=:](\w+)$/i);
        if (urlMatch) tableNumber = urlMatch[1];
        else if (plainMatch) tableNumber = plainMatch[1];

        scanner.clear().catch(() => {});
        window.location.href = `${window.location.origin}${window.location.pathname}?table=${encodeURIComponent(tableNumber)}`;
      },
      () => {}
    );

    return () => { scanner.clear().catch(() => {}); };
  }, []);

  const handleManualEntry = () => {
    const table = prompt("Enter table number:");
    if (table?.trim()) {
      window.location.href = `${window.location.origin}${window.location.pathname}?table=${encodeURIComponent(table.trim())}`;
    }
  };

  return (
    <div className="scanner-page">
      <div className="scanner-header">
        <div className="logo-mark">🍔</div>
        <h1>Yummy Express</h1>
        <p>Scan your table's QR code to view the menu</p>
      </div>

      <div className="scanner-container">
        <div className="scanner-frame">
          <div id="qr-reader" />
        </div>
        {error && <p className="scanner-error">{error}</p>}
        <div className="scanner-hint">
          <span>Point your camera at the QR code on your table</span>
        </div>
      </div>

      <button className="manual-btn" onClick={handleManualEntry}>
        Enter Table Number Manually
      </button>

      <div className="scanner-footer">
        <span>Powered by Yummy Express 🍕</span>
      </div>
    </div>
  );
}
