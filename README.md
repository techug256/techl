# Website lead board

Every morning this project searches the web for organisations asking for a website, reads each page, extracts the deadline, scope and contacts with an AI model, and publishes them on a public page with a link back to the original post.

## Set up (about 15 minutes)

1. Create a free GitHub account and a new repository. Upload this whole folder to it.
2. Get two free API keys (no credit card):
   - Tavily (https://tavily.com). The free plan gives about 1,000 credits a month. This job runs 9 searches a day, so it stays well inside that.
   - Google Gemini (https://aistudio.google.com/apikey). The free tier has daily and per-minute limits, which is why the job reads at most 25 pages a day, slowly. Google may use free-tier prompts to improve its models, and the pages read here are public.
   Free limits change, so check both pricing pages.
3. In the repository go to Settings > Secrets and variables > Actions and add two secrets named `TAVILY_API_KEY` and `GEMINI_API_KEY`.
4. Go to Settings > Pages. Set the source to the `main` branch and the `/docs` folder. Your site appears at the address shown there.
5. Go to the Actions tab, open "Daily leads" and press Run workflow to test it. After that it runs every day at 05:00 UTC (08:00 Kampala).

## Change what it looks for

Edit `config.json`: countries (3 are searched each day, rotating through the list), search phrases, how many pages to read per run, and how long closed leads stay listed.

## What it cannot do

- It reads public pages and public search results only. LinkedIn, Facebook and X block most scraping, so those posts only appear when a search result shows enough text.
- Contacts are only what the poster published for applications.
- Some pages will be missed or misread. Open the original link before you apply.
