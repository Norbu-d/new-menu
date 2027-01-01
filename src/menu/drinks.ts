/** Menu sections that are poured rather than cooked. Goes by the section's name, like the kitchen ticket always did. */
const DRINK = /\b(drinks?|beverages?|juices?|teas?|coffees?|bar|shakes?|milkshakes?|smoothies?|mocktails?|cocktails?|lassis?|sodas?|water|beers?|wines?|whisk(?:e?y|e?ys|ies)|vodkas?|rums?|gins?|brandy|cognacs?|tequilas?|liquors?|liqueurs?|spirits?|sojus?|sakes?|ara|tongba)\b/i;
/** "Bar Snacks" and "Beer Food" are cooked, whatever they are served with. */
const COOKED = /\b(snacks?|foods?|bites?|meals?|combos?|sides?)\b/i;

export const isDrinkSection = (category: string): boolean => DRINK.test(category) && !COOKED.test(category);
