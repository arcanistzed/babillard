# Privacy and safety compliance

The record behind the public privacy policy, terms, and Safety page. It's our best reading of the rules, not legal advice, and a lawyer should review it before the app is in the stores.

Daniel Thorp is the privacy officer. Requests go to privacy@babillard.app, and safety concerns to safety@babillard.app.

## What applies

| Law | Status on November 7, 2026 | Effect on Babillard |
|---|---|---|
| PIPEDA | In force | The main privacy law for this app |
| Quebec Law 25, Consumer Protection Act, Charter of the French Language | In force | Applies because the Ottawa region includes Gatineau and Quebec users can join |
| CASL | In force | Low exposure. The app sends no marketing |
| Bill C-36, Protecting Privacy and Consumer Data Act | At second reading | Would replace PIPEDA's privacy rules. Prepared for below |
| Bill C-34, Safe Social Media Act | In committee | Probably won't apply soon. Prepared for below |

Check both bills on [LEGISinfo](https://www.parl.ca/legisinfo/en/bills?parlsession=45-1) before relying on this table. They can change before they pass, and much of the detail is left to regulations.

## Bill C-36

| What it asks for | What we do | Still to do |
|---|---|---|
| Consent in plain language, with express consent as the default | A tick box at sign-up, linking to a plain-language policy | Nothing |
| A right to have personal information deleted | Delete account in the app, and by email request | Nothing |
| An explanation of automated decisions with a significant effect | Ranking is explained in the policy, and moderation decisions are made by people. Age only filters suggestions through ranges each person sets themselves, and a range starts open | Nothing unless ranking starts to have significant effects |
| A documented privacy program, scaled to the data held | This file | Review it once a year |
| A privacy impact assessment before sending data outside Canada | The transfer notes below | Redo them if a provider changes |
| Higher standards for children's data | The app is 18 and over, and closes accounts of anyone younger | Nothing |
| Data mobility | Copies by email request | Wait for the regulations that define the framework |

## Bill C-34

Regulated services are defined by a user count that regulations will set, or by designation. An adults-only app of this size is unlikely to qualify soon. Private messaging features are excluded, which covers our chats. If it does come to apply:

| What it asks for | What we do | Still to do |
|---|---|---|
| Keep people under 16 off social media, using age checks | 18 and over, by date of birth at sign-up | A self-declared date of birth wouldn't count as an age check. Add age assurance if the app becomes regulated |
| Ways to block people and flag harmful content | Both are in the app | Nothing |
| Remove child sexual abuse material and intimate images shared without consent within 24 hours, with a chance to respond and ask for reconsideration | Dedicated urgent report reasons, a 24-hour target, photo removal for moderators, and a written route to reconsideration | Nothing |
| Published user guidelines and a designated contact | The terms and the Safety page | Nothing |
| A public digital safety plan | The Safety page covers the basics | Write the full plan if the app becomes regulated |
| Label synthetic media | The app has no AI generation, and photos are profile pictures only | Nothing |
| Chatbot duties | The app has no chatbot | Nothing |

## Where data goes

| Provider | What it holds | Where | Why it's acceptable |
|---|---|---|---|
| Cloudflare | The database, encrypted messages, photos, and request logs. Web Analytics on babillard.app pages: the page, referrer, browser, operating system, device type, country, and load time | Global, possibly the United States | Messages are ciphertext. The rest is what the service needs, and the policy says so. The analytics beacon is injected at Cloudflare's edge by the zone's Web Analytics setting, not by code in this repo, and Cloudflare says it uses no cookies or localStorage |
| Amazon SES | Email addresses and email text | The region set in `SES_REGION` | Needed for sign-in. Report alerts carry no names |
| Expo, Google, Apple | Push tokens, sender names, and "New message" | United States | Push text never holds the message |
| Cloudflare Workers AI, while `AI_PROVIDER` is `workers-ai` (the default) | For wording help (`suggestWording`): a suggested topic's title, blurb, and kind. For a moderator's draft (`draftForModerator`): also its field tags and the name of the suggester's current city and province | Global, possibly the United States. Cloudflare's [subprocessor list](https://www.cloudflare.com/gdpr/subprocessors/cloudflare-services/) names CoreWeave (United States) and Nebius (England) for Workers AI | Never messages, names, or contact details. The policy lists the same fields. Cloudflare [says](https://developers.cloudflare.com/workers-ai/platform/data-usage/) it doesn't train on this content or keep it after answering. AI Gateway would log it, so the code doesn't use one |
| Anthropic, only while `AI_PROVIDER` is `anthropic` | The same fields as Workers AI | United States | Never messages, names, or contact details. The policy names whichever provider the setting picks. Anthropic doesn't train on API data. It keeps requests and answers for 30 days, which Claude Opus 5.6 [requires](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention#model-specific-data-retention-requirements) |

## Retention

The cron sweep in `apps/api/src/cron.ts` enforces the schedule in the policy, including the two-year limits on closed reports, moderation history, and inactive accounts. A banned person's record stays while the ban lasts.

Deleting an account (`deleteAccount` in `apps/api/src/lib/accounts.ts`) removes the blocks the person made but keeps the blocks other people made on them, so a blocked person can't delete and sign up again to reach the person who blocked them. While at least one such block remains, the deleted record's email field holds `blocked-<HMAC-SHA256(AUTH_SECRET, "blocked-email:" + email)>@deleted.invalid` instead of `deleted-<id>@deleted.invalid`. Whether a block remains is decided inside the delete batch, so a block made or removed during the deletion is counted. The hash isn't reversible, but anyone holding `AUTH_SECRET` can test a guessed address against it, so it's treated as personal information and the policy says so. Signing in with a matching address (`inheritBlocks` in `apps/api/src/lib/blocks.ts`) moves those blocks to the new account and drops the hash. It's also dropped once nobody blocks the record any more, when the last blocker unblocks or deletes their own account (`releaseUnblockedTombstones`). A banned blocker can do neither, so the hash lasts as long as that ban. An account nobody blocked keeps no hash, and a deleted account can't be blocked.

Meetup outcome answers and takeaway lines (`meetup_outcomes`) have no separate limit. They're the data behind each topic's percentages, so the sweep leaves them alone, and they go when the person deletes their account or the inactive-account sweep removes it. Deleting a row also takes an approved takeaway off the topic page. Takeaways aren't end-to-end encrypted: a moderator approves each one before it appears publicly without a name, and the in-app form says so before anyone writes one.

## If there's a breach

1. Work out what was exposed and contain it: rotate `AUTH_SECRET` and any keys, and end sessions if needed.
2. Decide whether it creates a real risk of significant harm.
3. If it does, tell the people affected and the Privacy Commissioner of Canada as soon as possible, and the Commission d'accès à l'information for Quebec users.
4. Keep a record of every breach for two years, even a minor one.

## If a report involves a child

Ban the account, keep the evidence, and report it to Cybertip.ca, as the mandatory reporting law requires. Call police if a child is in immediate danger.

## Known gaps

- Rotating `AUTH_SECRET` (step 1 of a breach) makes the kept email hashes of deleted, blocked accounts unrecognizable, so those people could sign up again unblocked. Blocks on accounts that still exist aren't affected.
- The email hash matches the exact address only. Someone can sign up again with another address, or an alias of the same inbox, and the blocks won't follow.

- City and region names are English only, and topics people suggest appear as written.
- A lawyer hasn't reviewed the French or English text.
- The policy doesn't name the right to complain to the Privacy Commissioner. The right exists either way, and anyone who complains to us is told about it, as PIPEDA expects. Ask the lawyer whether the policy should say so too.
