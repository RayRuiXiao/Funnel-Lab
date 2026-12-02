# Demo: five minutes

A click path through the prototype. Numbers are from the seeded synthetic data (`npm run seed`), so they'll match.

**Before:** run `npm run dev`, open http://localhost:5173, use a wide window, and start with Ask AI closed. Set `ANTHROPIC_API_KEY` if you'll show the chat.

| Time | Do | Say |
|---|---|---|
| **0:00** | **Funnel → Overview.** | "La Roche-Posay tracking the New Zealand dermocosmetic skincare market against six competitors. Funnel, timeline, conversion, statements and category profile are rebuilt on an API shaped like Tracksuit's public v2." |
| **0:30** | Point at **Consideration ▼ 6.8 pts**. Open **Funnel → Timeline**. | "Consideration fell, and the arrow only shows because the change is statistically significant, not noise. CeraVe went the other way." |
| **1:00** | **Demographics:** tick Female, then 18 to 24 years, then Auckland. | "The dashboard normally allows one group at a time, because stacking shrinks the sample. The API already lets you stack, so I made it safe instead of blocking it." |
| **1:20** | Click the **Reliability** chip: Directional, 107 people. | "Plain words, not a '% confident' score. A realistic range instead of a single number, and the smallest change it can detect." |
| **1:40** | Click **Extend to 6 months** → **Solid**, 207 people. | "Free fixes come first. The trade-off: a longer window is slower to react, so the number moves too. Only if nothing free works does it offer a boost, and that's a request to the Brand Champion, not a checkout." |
| **2:15** | Clear the filters. Open **Why? ✦**. | "Ask AI can't explain causes today. This can, with a rule: statistics decide, and the AI only writes it up." |
| **2:30** | Walk down the page. | "Real drop, p < 0.001. It's in conversion, not reach: awareness held. Concentrated in 18–34-year-olds in Auckland. 'Good value for money' fell 14.8 points among people aware of the brand, and AI assistants started calling it 'pricier than CeraVe' in August, before the survey moved. CeraVe picked those people up. The Cetaphil refresh is named and ruled out." |
| **3:15** | Switch to **preference**, filter Region: Otago. | "Same engine on a small move: 'most likely noise', with no made-up cause. That's the behaviour that earns trust." |
| **3:40** | Click **Ask AI** (bottom right) → *Why did our consideration drop?* Then dock it with the sidebar button. | "The same tools are exposed over MCP and in this chat. You can see which tools it ran. Every number it gets comes with its reliability, so it can't drop the caveat." |
| **4:15** | Ask *Boost 18–24 year olds in Otago*. | "Anything commercial waits for a click. Here it proposes and I confirm. Over MCP, Claude asks me to approve the call." |
| **4:40** | Show the repo's PR list. | "Built in reviewed PRs with CI on every one. Testing found real bugs, like an inverted ranking and a crash only the browser caught, and the PRs say so." |

**If there's no API key:** skip the chat, or show that it explains what's missing. The Why? page still works with its template summary.

**If asked "how would this scale?":** see [`ARCHITECTURE.md` §2](ARCHITECTURE.md#2-at-tracksuits-scale-proposal).
