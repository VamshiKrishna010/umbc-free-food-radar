import re

class FoodDetector:
    """Detects free food keywords in event titles and descriptions."""

    # Whole words only, so "Tacoma", "Sodality" or "buyer" don't count.
    FOOD_KEYWORDS = [
        r'free\s+food', r'pizzas?', r'lunch(?:es)?', r'dinners?', r'breakfasts?',
        r'refreshments', r'snacks', r'catering', r'buffets?',
        # "meal plan" / "meal swipes" are dining services, not food at an event
        r'meals?(?!\s+(?:plans?|swipes?|points?|exchanges?|equivalency))',
        # "provided" only counts with something to eat or drink in front of it:
        # "food will be provided", not "transportation provided"
        r'(?:food|drinks?|beverages?|treats?|desserts?)\s+(?:will\s+be\s+|is\s+|are\s+)?(?:provided|served)',
        r'cookies?', r'brownies?', r'donuts?', r'bagels?',
        r'tacos?', r'burgers?', r'pasta', r'sodas?', r'beverages',
    ]

    UNLIKELY_KEYWORDS = [
        r'bring\s+your\s+own', r'available\s+for\s+purchase', r'buy',
        r'ticket\s+required', r'sold\s+out',
        # Paid events from ticket sites ("Tickets from $85.00", Eventbrite)
        r'tickets?\s+from\s+[$\u00a3\u20ac]?\s*\d+',
    ]

    def __init__(self):
        self.food_pattern = re.compile(r'\b(?:' + '|'.join(self.FOOD_KEYWORDS) + r')\b', re.IGNORECASE)
        self.unlikely_pattern = re.compile(r'\b(?:' + '|'.join(self.UNLIKELY_KEYWORDS) + r')\b', re.IGNORECASE)

    def contains_food(self, text: str) -> bool:
        if not text:
            return False

        # Check for food keywords
        has_food = self.food_pattern.search(text) is not None

        # Check for counter-indicators (like "available for purchase")
        has_exclusion = self.unlikely_pattern.search(text) is not None

        return has_food and not has_exclusion

    def get_matched_item(self, text: str) -> str:
        match = self.food_pattern.search(text or "")
        if not match:
            return ""
        item = match.group(0)
        # "Food will be provided" -> "Food", so the keyword stays a short label
        if re.search(r'\b(?:provided|served)$', item, re.IGNORECASE):
            return item.split()[0]
        return item
