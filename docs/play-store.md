# Google Play

How to publish the Android app on Google Play. The `production` build profile makes the App Bundle Play needs. That build never offers the APK from babillard.app, because Play forbids apps from updating themselves outside Play. A version too old to work sends people to the Play listing instead.

## Steps

1. **Register** at play.google.com/console as a personal developer. It costs US$25 once and needs an identity check. The same registration covers Android's developer verification for sideloaded apps.
2. **Create the app** as Babillard, a free app with no ads, in English (Canada) with a French (Canada) translation.
3. **Build the bundle.**
   ```bash
   cd apps/mobile && npx eas-cli build --platform android --profile production
   ```
   Upload the first bundle by hand in the Console, because Google's API can't create an app's first release.
4. **Add Play's signing key in two places.** Play re-signs the app with its own key, so the fingerprints change.
   - Copy the SHA-256 under Test and release > App integrity > App signing into `ANDROID_CERT_SHA256` in `apps/api/wrangler.jsonc`, after the current one and a comma (keep the EAS key, which still signs the website's APK), and deploy the API. Check that `https://babillard.app/.well-known/assetlinks.json` lists both. Otherwise sign-in, topic and invite links won't open the Play install.
   - Add its SHA-1 to the Android API key's restrictions in Google Cloud > Credentials. Otherwise push token registration fails.
5. **Run the closed test.** A new personal account needs 12 testers opted in for 14 days in a row before the app can go public, so about three weeks.
6. **Let EAS upload later builds.** In Google Cloud, create a service account with access to the app in Play Console, download its JSON key, and save it as `apps/mobile/play-service-account.json`, which Git ignores.
   ```bash
   cd apps/mobile && npx eas-cli submit --platform android --profile production
   ```
   That uploads to the internal track, and you promote the release in the Console.
7. **Publish JavaScript-only fixes over the air** with `cd apps/mobile && node scripts/update-android.ts --channel production "What changed"`. The script sets `EXPO_PUBLIC_DISTRIBUTION=play` from `eas.json`, so the update never offers the APK, and refuses when native code changed since the newest production build. Never run `eas update --channel production` by hand. Native changes need a new bundle through steps 3 and 6.

People who installed the APK from babillard.app can't update to the Play version in place, because the signatures differ. They uninstall and install from Play, then sign in again. Messages from before only come back if they saved a backup.

## Listing

**Short description**

- English: Pick topics, match with people in your city, and meet in person.
- French: Choisissez des sujets et rencontrez en personne des gens de votre ville.

**Full description (English)**

Babillard is for people who want to talk about ideas face to face.

Swipe through topics like tipping, the four-day week, loneliness, walkable cities, esports, and the questions your city is arguing about. When enough people near you pick the same topic, a small group forms and you plan a meetup together. You can also match one on one with someone who picked the same things.

- Groups of 3 to 8 people, formed around one topic in your city, small or larger as you prefer.
- End-to-end encrypted chat. We can't read your messages.
- Your stance on a question is never shown as yours.
- Choose the ages you want to meet. Others see your age, never your birth date.
- In English and French.

Babillard is for people 18 and over. It's free, with no ads, and we don't sell your information.

**Full description (French)**

Babillard est pour les gens qui veulent discuter d'idées en personne.

Parcourez des sujets comme le pourboire, la semaine de quatre jours, la solitude, les villes marchables, les sports électroniques et les questions qui animent votre ville. Quand assez de gens près de vous choisissent le même sujet, un petit groupe se forme et vous planifiez une rencontre ensemble. Vous pouvez aussi être jumelé avec une personne qui a fait les mêmes choix.

- Des groupes de 3 à 8 personnes, formés autour d'un sujet dans votre ville, petits ou plus grands selon vos préférences.
- Des conversations chiffrées de bout en bout. Nous ne pouvons pas lire vos messages.
- Votre position sur une question n'est jamais présentée comme la vôtre.
- Choisissez l'âge des personnes que vous voulez rencontrer. Les autres voient votre âge, jamais votre date de naissance.
- En français et en anglais.

Babillard est réservé aux personnes de 18 ans et plus. L'application est gratuite, sans publicité, et nous ne vendons pas vos renseignements.

**Links**

- Privacy policy: https://babillard.app/privacy
- Account deletion: https://babillard.app/privacy. The "Deleting your account" section explains the in-app steps and gives privacy@babillard.app for requests without the app.

## App content answers

- **Target audience:** 18 and over only.
- **Content rating:** people can talk to each other, meet in person, and share photos. There's no violence, gambling, or purchasing.
- **Ads:** none.
- **Data safety** answers come from the privacy policy. Check them against it before submitting.

| Data (Play category) | Collected | Shared | Why | Optional |
| --- | --- | --- | --- | --- |
| Email address (Personal info) | Yes | No | Account management, sign-in | No |
| Name (Personal info) | Yes | No | App functionality | No |
| Date of birth, role, campus, fields, school email (Other personal info) | Yes | No | App functionality, age check (shown as age) | No |
| Approximate location (Location) | Yes | No | App functionality. The city is stored on our servers; GPS coordinates stay on the phone | No |
| Photos | Yes | No | App functionality (profile picture) | Yes |
| Line about yourself, suggested topics (Other user-generated content) | Yes | No | App functionality | Yes |
| Messages (Other in-app messages) | No | No | End-to-end encrypted, so we can't read them. Play exempts end-to-end encrypted data | |
| App interactions (topics, swipes, matches, meetups, usage events) | Yes | No | App functionality, Analytics | No |
| Crash logs (App info and performance) | Yes | No | Analytics. No account ID, deleted after 30 days | No |
| Other app performance data (app version, platform, daily activity) | Yes | No | Analytics | No |
| Device or other IDs (push token) | Yes | No | App functionality (notifications) | Yes |

- Precise location: not collected. The app asks for coarse location only, and `ACCESS_FINE_LOCATION` is blocked in `app.config.ts`.
- First-party usage analytics (daily active use per account, app version, platform, counts of product events such as swipes and matches) stay in our own database and aren't shared. Mark them as linked to the account if the stored rows carry an account ID.

- Data is encrypted in transit, nothing is sold or shared for advertising, and people can delete their account in the app.
- Cloudflare, Amazon, Expo, Google, and Apple (and Anthropic, if `AI_PROVIDER` is set to it) process data for us as service providers, which Play doesn't count as sharing.
