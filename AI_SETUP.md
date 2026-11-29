# Lexi AI setup

Lexi's AI features use a small Cloudflare Worker as a private gateway to the OpenAI Responses API. The browser never receives the OpenAI API key.

## What it provides

- English questions, grammar explanations, sentence analysis, and translation.
- AI-generated English cloze passages with four options per blank, answer explanations, and distractor explanations.
- AI-assisted Chinese glosses when the original dictionary has no Chinese translation; an installed KOReader gloss is passed as extra context.
- Local caching of AI word translations in the existing IndexedDB database.

Lexi routes routine explanations and word translations to `gpt-6-luna` for low cost, while grammar analysis, sentence analysis, and cloze generation use `gpt-6.2-sol` for stronger reasoning. Both model IDs can be changed in `wrangler.toml`. The current source uses Structured Outputs and validates cloze structure before returning it.

## Deploy the Worker

This step requires the site owner to use their own Cloudflare account and OpenAI API account. It is intentionally not performed by the repository code.

1. Install Node.js and Wrangler, then sign in to Cloudflare:
   `npm install -g wrangler@latest`
   `wrangler login`
2. Enter the Worker directory:
   `cd ai-worker`
3. Set the two secrets. Generate an access token with at least 32 random bytes (for example, `openssl rand -hex 32` on macOS/Linux). Use the same token in Lexi's Settings:
   `wrangler secret put OPENAI_API_KEY`
   `wrangler secret put LEXI_ACCESS_TOKEN`
4. Deploy:
   `wrangler deploy`
5. Copy the resulting Worker URL (for example, `https://lexi-ai.<your-subdomain>.workers.dev`).
6. In Lexi, open **設定 → AI 英文助理**, enter the Worker URL and the same access token, save, then test the connection.

Do not commit API keys or access tokens to Git. Do not paste them into source files, issues, or pull requests.

## Usage and cost controls

- The Worker checks a private bearer token before processing any request.
- It only accepts the configured GitHub Pages origin.
- Request size and text lengths are bounded.
- Cloudflare's approximate rate limiter is set to 8 weighted units per 60 seconds; cloze generation consumes 3 units.
- Model output is capped per task.
- OpenAI API charges are separate from a ChatGPT subscription. Set an API project budget/usage alert before enabling the service.
- Current GPT-6 Luna text pricing is **US$0.10 / 1M input tokens** and **US$0.50 / 1M output tokens**. GPT-6.2 Sol is **US$2 / 1M input tokens** and **US$10 / 1M output tokens**. As a rough example, a routine Luna request using 1,000 input + 500 output tokens costs about **US$0.00035**. A deeper Sol cloze request using 2,000 input + 3,000 output tokens costs about **US$0.034**. Actual usage varies by prompt, reasoning, and response length.
- Cloudflare Workers Free currently includes up to 100,000 requests per day, subject to Cloudflare's current limits.
- Rate limits are approximate and local to Cloudflare locations, not a strict global spending cap. Provider-side usage controls remain important.

## Data and privacy

The Worker forwards only the current task payload and a short in-memory conversation history to OpenAI. It does not write user prompts to a database. The app stores the Worker URL and access token in the current browser's local storage; the token is not included in the GitHub repository. AI word translations are cached in the existing local IndexedDB store and included in Lexi backups only if the word record is exported.

The Worker does not provide user accounts or public multi-user authentication. Treat this as a personal-use deployment. Do not share the access token publicly. A public multi-user product would need real user authentication, per-user quotas, abuse controls, and a privacy policy.

## Quality limitations

AI-generated explanations and cloze questions can still be wrong. Structured Outputs guarantees the response shape, not linguistic correctness. The Worker checks that each cloze item has four distinct options, that its answer is among them, and that the passage contains the matching numbered blank. It cannot mathematically prove that only one answer is linguistically defensible. Review generated items before treating them as formal assessment material.
