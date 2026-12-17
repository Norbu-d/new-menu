import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import QRScanner from "./pages/QRScanner";
import MenuPage from "./pages/MenuPage";

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<RouterGate />} />
        <Route path="*" element={<Navigate to="/" />} />
      </Routes>
    </BrowserRouter>
  );
}

// If URL has ?table=N → go straight to menu, otherwise show QR scanner
function RouterGate() {
  const params = new URLSearchParams(window.location.search);
  const table = params.get("table");
  if (table) return <MenuPage tableNumber={table} />;
  return <QRScanner />;
}
