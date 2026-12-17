import { useState, useEffect } from "react";
import { ShoppingCart, Search, Menu, X, Plus, Minus, ChevronRight, QrCode, Info, UtensilsCrossed } from "lucide-react";
import { menuItems, categories, specialOffers } from "../data/menu";
import { sendOrderToTelegram } from "../services/telegram";

// Tracks whether the viewport matches the desktop breakpoint used in index.css
// (min-width: 1024px), staying in sync as the window is resized.
function useIsDesktop() {
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches
  );

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const handler = (e) => setIsDesktop(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  return isDesktop;
}

export default function MenuPage({ tableNumber }) {
  const [activeCategory, setActiveCategory] = useState("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [cart, setCart] = useState([]);
  const [cartOpen, setCartOpen] = useState(false); // controls mobile bottom-sheet only
  const [sidebarOpen, setSidebarOpen] = useState(false); // controls mobile drawer only
  const [orderSuccess, setOrderSuccess] = useState(false);
  const [ordering, setOrdering] = useState(false);
  const [orderError, setOrderError] = useState(null);
  const isDesktop = useIsDesktop();

  const filteredItems = menuItems.filter(item => {
    const matchCat = activeCategory === "All" || item.category === activeCategory;
    const matchSearch = item.name.toLowerCase().includes(searchQuery.toLowerCase());
    return matchCat && matchSearch;
  });

  const cartCount = cart.reduce((sum, i) => sum + i.quantity, 0);
  const cartTotal = cart.reduce((sum, i) => sum + i.price * i.quantity, 0);

  const addToCart = (item) => {
    setCart(prev => {
      const existing = prev.find(c => c.id === item.id);
      if (existing) return prev.map(c => c.id === item.id ? { ...c, quantity: c.quantity + 1 } : c);
      return [...prev, { ...item, quantity: 1 }];
    });
  };

  const removeFromCart = (id) => {
    setCart(prev => {
      const existing = prev.find(c => c.id === id);
      if (existing?.quantity === 1) return prev.filter(c => c.id !== id);
      return prev.map(c => c.id === id ? { ...c, quantity: c.quantity - 1 } : c);
    });
  };

  const getQty = (id) => cart.find(c => c.id === id)?.quantity || 0;

  const placeOrder = async () => {
    if (cart.length === 0) return;
    setOrdering(true);
    setOrderError(null);
    try {
      await sendOrderToTelegram(tableNumber, cart);
      setOrderSuccess(true);
      setCart([]);
      setCartOpen(false);
      setTimeout(() => setOrderSuccess(false), 4000);
    } catch (err) {
      setOrderError("Failed to send order. Check bot token/chat ID.");
    } finally {
      setOrdering(false);
    }
  };

  const goToScanner = () => {
    window.location.href = window.location.pathname;
  };

  const showFiltered = activeCategory !== "All" || !!searchQuery;

  return (
    <div className="app">
      {/* Sidebar: slide-over drawer on mobile, permanent rail on desktop (see CSS @media 1024px) */}
      <div className={`sidebar ${sidebarOpen ? "open" : ""}`}>
        <div className="sidebar-brand">
          <span className="sidebar-logo">🍔</span>
          <div>
            <div className="sidebar-brand-name">Yummy Express</div>
            <div className="sidebar-table-label">📍 Table {tableNumber}</div>
          </div>
        </div>
        <nav className="sidebar-nav">
          <button
            className={`sidebar-item ${activeCategory === "All" && !searchQuery ? "active" : ""}`}
            onClick={() => { setActiveCategory("All"); setSearchQuery(""); setSidebarOpen(false); }}
          >
            <UtensilsCrossed size={18} /><span>Menu</span>
          </button>
          <button className="sidebar-item" onClick={goToScanner}>
            <QrCode size={18} /><span>Scan New Table</span>
          </button>
          <button className="sidebar-item" onClick={() => setSidebarOpen(false)}>
            <Info size={18} /><span>About Yummy Express</span>
          </button>
        </nav>
      </div>
      {/* Overlay only matters on mobile; hidden on desktop via CSS */}
      {sidebarOpen && <div className="overlay" onClick={() => setSidebarOpen(false)} />}

      {/* Main content column */}
      <div className="main">
        <div className="topbar">
          <button className="icon-btn menu-trigger" onClick={() => setSidebarOpen(true)}>
            <Menu size={20} />
          </button>
          <div className="search-wrap">
            <Search size={14} className="search-icon" />
            <input
              className="search-input"
              placeholder="Search menu..."
              value={searchQuery}
              onChange={e => { setSearchQuery(e.target.value); setActiveCategory("All"); }}
            />
          </div>
        </div>

        <div className="table-banner">
          <span className="table-tag">📍 Table {tableNumber}</span>
          <span className="welcome-txt">Welcome to Yummy Express!</span>
        </div>

        <div className="categories-scroll">
          {categories.map(cat => (
            <button
              key={cat}
              className={`cat-pill ${activeCategory === cat ? "active" : ""}`}
              onClick={() => { setActiveCategory(cat); setSearchQuery(""); }}
            >
              {cat}
            </button>
          ))}
        </div>

        {!showFiltered && (
          <>
            <Section title="Popular Items" onViewAll={() => setActiveCategory("All")}>
              {menuItems.filter(m => m.badge === "Popular").map(item => (
                <MenuCard key={item.id} item={item} qty={getQty(item.id)} onAdd={addToCart} onRemove={removeFromCart} />
              ))}
            </Section>
            <Section title="Special Offers" onViewAll={null}>
              {specialOffers.slice(0, 4).map(item => (
                <MenuCard key={item.id} item={item} qty={getQty(item.id)} onAdd={addToCart} onRemove={removeFromCart} />
              ))}
            </Section>
          </>
        )}

        {showFiltered && (
          <Section title={searchQuery ? "Search Results" : activeCategory} onViewAll={null}>
            {filteredItems.length === 0
              ? <p className="empty-msg">No items found 😕</p>
              : filteredItems.map(item => (
                <MenuCard key={item.id} item={item} qty={getQty(item.id)} onAdd={addToCart} onRemove={removeFromCart} />
              ))
            }
          </Section>
        )}

        <div style={{ height: cartCount > 0 ? 100 : 24 }} />
      </div>

      {/* Floating trigger — mobile only (hidden on desktop via CSS) */}
      {cartCount > 0 && (
        <div className="floating-cart" onClick={() => setCartOpen(true)}>
          <div className="floating-cart-left">
            <span className="floating-cart-count">{cartCount}</span>
            <span className="floating-cart-label">View Order</span>
          </div>
          <span className="floating-cart-total">${cartTotal.toFixed(2)}</span>
          <ShoppingCart size={18} />
        </div>
      )}

      {/*
        Cart panel: on mobile this only mounts when cartOpen is true (bottom sheet),
        so it doesn't block interaction with the menu when closed.
        On desktop (>=1024px) CSS turns .cart-drawer into a permanent docked column,
        so it stays mounted regardless of cartOpen, tracked live via useIsDesktop().
      */}
      {(cartOpen || isDesktop) && (
        <div className="cart-drawer">
          {cartOpen && <div className="cart-backdrop" onClick={() => setCartOpen(false)} />}
          <div className="cart-panel">
            <div className="cart-header">
              <div>
                <h2>Your Order</h2>
                <div className="cart-table-tag">📍 Table {tableNumber}</div>
              </div>
              <button className="cart-close" onClick={() => setCartOpen(false)}><X size={20} /></button>
            </div>

            {cart.length === 0 ? (
              <div className="cart-empty">
                <span>🧾</span>
                Your order is empty. Add something delicious from the menu.
              </div>
            ) : (
              <>
                <div className="cart-items">
                  {cart.map(item => (
                    <div key={item.id} className="cart-item">
                      <img src={item.image} alt={item.name} />
                      <div className="cart-item-info">
                        <span className="cart-item-name">{item.name}</span>
                        <span className="cart-item-price">${(item.price * item.quantity).toFixed(2)}</span>
                      </div>
                      <div className="cart-qty">
                        <button onClick={() => removeFromCart(item.id)}><Minus size={14} /></button>
                        <span>{item.quantity}</span>
                        <button onClick={() => addToCart(item)}><Plus size={14} /></button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="cart-divider" />

                <div className="cart-summary">
                  <div className="cart-summary-row"><span>Subtotal</span><span>${cartTotal.toFixed(2)}</span></div>
                  <div className="cart-summary-row muted"><span>Table</span><span>{tableNumber}</span></div>
                  <div className="cart-summary-row total"><span>Total</span><span>${cartTotal.toFixed(2)}</span></div>
                </div>
              </>
            )}

            {orderError && <p className="order-error">{orderError}</p>}

            <button className="order-btn" onClick={placeOrder} disabled={ordering || cart.length === 0}>
              {ordering ? "Sending to Kitchen... 📡" : `Place Order — $${cartTotal.toFixed(2)} 🚀`}
            </button>
          </div>
        </div>
      )}

      {orderSuccess && (
        <div className="toast-success">✅ Order sent! Table {tableNumber}</div>
      )}
    </div>
  );
}

function Section({ title, onViewAll, children }) {
  return (
    <div className="section">
      <div className="section-header">
        <h2>{title}</h2>
        {onViewAll && (
          <button className="view-all" onClick={onViewAll}>
            View All <ChevronRight size={14} />
          </button>
        )}
      </div>
      <div className="cards-grid">{children}</div>
    </div>
  );
}

function MenuCard({ item, qty, onAdd, onRemove }) {
  return (
    <div className="menu-card">
      <div className="card-img-wrap">
        <img src={item.image} alt={item.name} />
        {item.badge && <span className="card-badge">{item.badge}</span>}
      </div>
      <div className="card-body">
        <h3>{item.name}</h3>
        <p className="card-desc">{item.description}</p>
        <div className="card-footer">
          <div>
            <span className="card-price">${item.price.toFixed(2)}</span>
            <span className="card-price-max"> – ${item.maxPrice.toFixed(2)}</span>
          </div>
          <div className="card-actions">
            {qty > 0 ? (
              <div className="qty-ctrl">
                <button onClick={() => onRemove(item.id)}><Minus size={12} /></button>
                <span>{qty}</span>
                <button onClick={() => onAdd(item)}><Plus size={12} /></button>
              </div>
            ) : (
              <button className="add-btn" onClick={() => onAdd(item)}><Plus size={16} /></button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}