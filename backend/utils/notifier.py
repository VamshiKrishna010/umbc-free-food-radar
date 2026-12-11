import requests
import json
import os

class DiscordNotifier:
    """Sends event alerts to a Discord channel via Webhook."""
    
    def __init__(self, webhook_url: str):
        self.webhook_url = webhook_url

    def notify(self, event: dict):
        """Formats and sends an event to Discord."""
        if not self.webhook_url:
            print("No Discord Webhook URL provided. Skipping notification.")
            return

        desc = (event.get('description') or '')[:200]
        if len(desc) >= 200:
            desc += "..."

        # Discord rejects the whole message if a field value is empty, longer
        # than 1024 characters, or the embed url isn't a real http(s) link.
        def field(value, fallback):
            text = str(value or '').strip() or fallback
            return text[:1024]

        title = f"🍕 Free Food Alert: {str(event.get('title') or 'Event').strip()}"[:256]
        link = str(event.get('link') or '').strip()
        payload = {
            "embeds": [{
                "title": title,
                "description": desc,
                "color": 15158332, # Red
                "fields": [
                    {"name": "Date", "value": field(event.get('date'), 'N/A'), "inline": True},
                    {"name": "Keyword Found", "value": field(event.get('food_keyword'), 'food'), "inline": True},
                    {"name": "Source", "value": field(event.get('source'), 'Unknown'), "inline": True}
                ],
                "footer": {"text": "Campus Food Scraper Bot"}
            }]
        }
        if link.lower().startswith(('http://', 'https://')):
            payload["embeds"][0]["url"] = link

        try:
            response = requests.post(
                self.webhook_url, 
                data=json.dumps(payload),
                headers={'Content-Type': 'application/json'},
                timeout=(10, 20),
            )
            response.raise_for_status()
        except Exception as e:
            print(f"Error sending Discord notification: {e}")
