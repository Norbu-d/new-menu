export const categories = ["All", "Pizza", "Burger", "Pasta", "Dessert", "Drinks"];

export const menuItems = [
  // Pizza
  { id: 1, name: "Margherita Pizza", category: "Pizza", price: 12.99, maxPrice: 18.99, description: "Classic tomato, fresh mozzarella, basil", image: "https://images.unsplash.com/photo-1574071318508-1cdbab80d002?w=300&q=80", badge: "Popular", rating: 4.8 },
  { id: 2, name: "Sweet Onion Pizza", category: "Pizza", price: 7.99, maxPrice: 15.99, description: "Caramelized onions, cheese blend, herbs", image: "https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=300&q=80", badge: null, rating: 4.6 },
  { id: 3, name: "BBQ Chicken Pizza", category: "Pizza", price: 13.99, maxPrice: 19.99, description: "Smoky BBQ sauce, grilled chicken, red onion", image: "https://images.unsplash.com/photo-1513104890138-7c749659a591?w=300&q=80", badge: "New", rating: 4.7 },

  // Burger
  { id: 4, name: "Beef Burger", category: "Burger", price: 7.99, maxPrice: 13.99, description: "Juicy beef patty, lettuce, tomato, special sauce", image: "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=300&q=80", badge: "Popular", rating: 4.9 },
  { id: 5, name: "Crispy Chicken Burger", category: "Burger", price: 8.99, maxPrice: 14.99, description: "Crispy fried chicken, coleslaw, pickles", image: "https://images.unsplash.com/photo-1606755962773-d324e0a13086?w=300&q=80", badge: null, rating: 4.7 },
  { id: 6, name: "Double Smash Burger", category: "Burger", price: 11.99, maxPrice: 16.99, description: "Double smashed patties, American cheese, onions", image: "https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=300&q=80", badge: "Chef's Pick", rating: 4.8 },

  // Pasta
  { id: 7, name: "Spaghetti Carbonara", category: "Pasta", price: 10.99, maxPrice: 15.99, description: "Creamy egg sauce, pancetta, parmesan", image: "https://images.unsplash.com/photo-1612874742237-6526221588e3?w=300&q=80", badge: null, rating: 4.6 },
  { id: 8, name: "Penne Arrabbiata", category: "Pasta", price: 9.99, maxPrice: 14.99, description: "Spicy tomato sauce, garlic, fresh chili", image: "https://images.unsplash.com/photo-1563379926898-05f4575a45d8?w=300&q=80", badge: "Spicy 🌶️", rating: 4.5 },
  { id: 9, name: "Fettuccine Alfredo", category: "Pasta", price: 11.99, maxPrice: 16.99, description: "Rich cream sauce, parmesan, black pepper", image: "https://images.unsplash.com/photo-1645112411341-6c4fd023882c?w=300&q=80", badge: null, rating: 4.7 },

  // Dessert
  { id: 10, name: "Chocolate Cone", category: "Dessert", price: 4.99, maxPrice: 7.99, description: "Rich chocolate ice cream, waffle cone", image: "https://images.unsplash.com/photo-1497034825429-c343d7c6a68f?w=300&q=80", badge: "Popular", rating: 4.9 },
  { id: 11, name: "Luxury Pink Cake", category: "Dessert", price: 7.99, maxPrice: 15.99, description: "Layered rose cake, cream frosting, berries", image: "https://images.unsplash.com/photo-1464349095431-e9a21285b5f3?w=300&q=80", badge: "Special", rating: 4.8 },
  { id: 12, name: "Tiramisu", category: "Dessert", price: 6.99, maxPrice: 10.99, description: "Classic Italian dessert, espresso, mascarpone", image: "https://images.unsplash.com/photo-1571877227200-a0d98ea607e9?w=300&q=80", badge: null, rating: 4.7 },

  // Drinks
  { id: 13, name: "Mango Smoothie", category: "Drinks", price: 4.99, maxPrice: 6.99, description: "Fresh mango, yogurt, honey blend", image: "https://images.unsplash.com/photo-1553530666-ba11a7da3888?w=300&q=80", badge: "Fresh", rating: 4.8 },
  { id: 14, name: "Iced Latte", category: "Drinks", price: 3.99, maxPrice: 5.99, description: "Espresso, cold milk, ice cubes", image: "https://images.unsplash.com/photo-1461023058943-07fcbe16d735?w=300&q=80", badge: null, rating: 4.6 },
  { id: 15, name: "Berry Blast", category: "Drinks", price: 5.99, maxPrice: 7.99, description: "Mixed berries, lemon, sparkling water", image: "https://images.unsplash.com/photo-1544145945-f90425340c7e?w=300&q=80", badge: "New", rating: 4.7 },
];

export const specialOffers = menuItems.filter(item => item.badge === "Popular" || item.badge === "Special");
