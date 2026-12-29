// The published text of the policy, terms, and safety page. This file is the source of truth: edit it here,
// and bump LEGAL_VERSION if people need to agree again.

import type { AiProvider } from "../lib/ai";

export type LegalPage = "privacy" | "terms" | "safety";
export type Language = "en" | "fr";

export const LEGAL_PATHS: Record<LegalPage, Record<Language, string>> = {
  privacy: { en: "/privacy", fr: "/confidentialite" },
  terms: { en: "/terms", fr: "/conditions" },
  safety: { en: "/safety", fr: "/securite" },
};

/** Who receives suggested topics for drafting help. The policy shows the entry for the provider AI_PROVIDER names. */
const AI_ENTRY: Record<AiProvider, Record<Language, string>> = {
  "workers-ai": {
    en: "- Cloudflare also runs the AI model that helps with topics people suggest. When you ask for clearer wording, the model receives the topic's text and whether it's a question. When a moderator asks for a draft of the French version and where the topic should appear, it also receives the topic's fields and the name of the suggester's city and province. It never receives messages, names, or contact details, and Cloudflare doesn't use this text to train AI models.",
    fr: "- Cloudflare fait aussi fonctionner le modèle d'IA qui aide pour les sujets proposés. Quand vous demandez une formulation plus claire, le modèle reçoit le texte du sujet et le fait qu'il s'agit ou non d'une question. Quand l'équipe de modération demande une ébauche de la version française et de l'endroit où le sujet devrait paraître, il reçoit aussi les domaines du sujet et le nom de la ville et de la province de la personne qui l'a proposé. Il ne reçoit jamais de messages, de noms ni de coordonnées, et Cloudflare n'utilise pas ce texte pour entraîner des modèles d'IA.",
  },
  anthropic: {
    en: "- Anthropic helps with topics people suggest. When you ask for clearer wording, it receives the topic's text and whether it's a question. When a moderator asks for a draft of the French version and where the topic should appear, it also receives the topic's fields and the name of the suggester's city and province. It never receives messages, names, or contact details, and it doesn't use this text to train its models.",
    fr: "- Anthropic aide pour les sujets proposés. Quand vous demandez une formulation plus claire, elle reçoit le texte du sujet et le fait qu'il s'agit ou non d'une question. Quand l'équipe de modération demande une ébauche de la version française et de l'endroit où le sujet devrait paraître, elle reçoit aussi les domaines du sujet et le nom de la ville et de la province de la personne qui l'a proposé. Elle ne reçoit jamais de messages, de noms ni de coordonnées, et n'utilise pas ce texte pour entraîner ses modèles.",
  },
};

/** Marks where that entry goes. */
const AI = "{{AI}}";

const privacyEn = `# Privacy policy

Last updated: December 29, 2026

Babillard helps people find others nearby who want to talk about the same topics, then meet in person. In this policy, "we" means the operator of Babillard, named in our Terms of use. We're based in Canada. Our privacy officer is responsible for how we handle your information. Questions and requests go to privacy@babillard.app.

## What we collect

**What you give us.** Your email address, first name, date of birth, role, fields of interest, what you're looking for, city, and campus. A photo and a line about yourself are optional.

**What you do in the app.** The topics and people you swipe on, your stance on question topics if you pick one, your messages (encrypted, so we can't read them), the meetups you propose and answer, whether you invited someone to one, whether you say a meetup happened, your answers to the short questions after it, any takeaway line you write, the topics you suggest, and the people you report or block.

**Device details.** A push notification token if you allow notifications, and your phone's public encryption key. Your IP address reaches our host with every request, and we use it to slow down abuse of sign-in. Our host keeps request logs, including IP addresses, for up to a week.

**Usage records.** On each day you use the app, we note the date, your account ID, your platform (Android or iPhone), and the app version and update. From these and the records above, we count totals such as how many people use the app each day, how many come back in the weeks after signing up, how many messages are sent, and which app versions are in use, so we can see whether Babillard is working and what to improve. We count messages without reading them or noting who sent them. These records stay in our own database. We use no third-party analytics in the app, no advertising ID, and no IP address for them, and we don't share or sell them. We keep each day's record for 400 days, or until you delete your account. After that, only totals that don't identify anyone remain.

**Crash reports.** If the app crashes it sends the error message, the technical trace, which kind of screen you were on (not what was on it), your platform, your phone's model and Android version, and the app version and update. These reports carry no account ID or name, and we delete them after 30 days. An error message could in rare cases contain text from the screen you were on. When our server hits an unexpected error, it keeps the error and the kind of request, also without an account ID, for 30 days.

**Website visits.** Pages on babillard.app load Cloudflare Web Analytics, which records the page you visited, the page that linked to it, your browser, operating system and device type, your country, and how long the page took to load. It doesn't set cookies, and we only see totals.

**iPhone waitlist.** If you join the waitlist on the website, we keep the email address you enter and the language of the page. We count the list to decide whether to make an iPhone version, and we use your address once, to tell you when it's ready. Joining doesn't create an account.

## Your consent

You agree to this policy by ticking the box when you sign up. Some of what you tell us is sensitive: your date of birth, your stance on questions, and whether you're open to dating. We require your date of birth because the app is only for adults. You can withdraw your consent at any time by deleting your account, since the app can't work without this information.

## Your location

If you tap the location icon, the app asks your phone for your rough location once and picks the nearest city on the phone. Your coordinates never reach our servers. Only the city you end up with does, and you can search for a city by hand instead.

## What other people see

People in your city who share a topic with you can see your first name, age, photo, line about yourself, role, campus, fields, what you're looking for, and the topics you share. If you verified a school email, they see that you did, but not the address.

Other people never see your date of birth or email address, only your age. Your stance on a question is never shown as yours, and you can change or clear it in Your topics. Group members can see how many of the group's first members gave each stance, but only when they don't all agree and no stance was given by just one person, so nobody's answer can be singled out. People in your city can see percentages for a question once at least 10 people have answered and they don't all agree.

People in a chat with you can see your messages and profile. Anyone with a meetup's share link can see its topic, time, and place, but not who's going. Your answers about how a meetup went only appear as percentages for its topic, once at least 5 people have answered. If a moderator approves a takeaway line you wrote, it appears on the topic's public page without your name. That page also shows how many people have picked the topic, once at least 5 have, but not who. If you report someone, we don't tell them it was you.

## How we use it

We use your information to sign you in, show you topics and people, form matches and groups, deliver messages, remind you about meetups, keep people safe, fix problems, and count how the app is used. Your date of birth confirms you're 18 or older and gives the age shown on your profile. If you set the ages you want to meet, we only suggest people in that range whose own range includes you, and we lean toward similar ages when forming groups. When a group forms around a question and everyone in it who answered gave the same answer, we swap its newest member for someone waiting who answered differently, if there is one. We don't sell your information and we don't show ads.

## How we choose what you see

The app ranks topics and people automatically, using your fields, the topics you pick, what you're looking for, your campus, your age, and how many people nearby picked a topic. A person, not the app, makes moderation decisions.

## Your messages

Messages are end-to-end encrypted. Only the phones of the people in a chat can read them, and we can't, so we couldn't hand them over even if asked. We can see who you chat with and when.

Meetup times and places, and notes the app itself adds to a chat, aren't encrypted, because we use them to send reminders and share links. Takeaway lines aren't encrypted either, because a moderator reads each one before it can be shown.

If you report someone from a chat, your phone automatically shares the reported message and up to five on each side of it with us, or the latest ten if you reported from their profile in that chat, so a moderator can review them. You don't choose which. If none of them is from the person you reported, it shares none. We keep that text with the report.

If you sign in on a new phone or reinstall the app, it can't read older messages unless you restore a backup. A backup is a file you choose to save, protected by a passphrase we never see.

Each chat's About screen has a security code you can compare in person, to check that nobody else was added.

## Emails and notifications

We email you only to sign you in, and about safety or your account. Push notifications tell you about matches, messages, new groups, and meetups. You can mute a chat in the app, or turn notifications off in your phone's settings. We don't send marketing.

## Who we share it with

We use these companies to run the service, and only for that purpose:

- Cloudflare hosts the app, the database, encrypted messages, and photos, and counts visits to the website.
- Amazon Web Services sends sign-in and moderation emails, so it handles your email address.
- Expo, Google, and Apple deliver push notifications, so they handle your device token and the notification text, which says who wrote to you but not what they said.
${AI}

These companies may process information outside Canada, including in the United States, where other laws apply. We also disclose information if the law requires it, or if we believe it's needed to protect someone from serious harm. If Babillard moves to a company or a new owner, your information moves with it under this policy, and we'll tell you.

## How long we keep it

- Sign-in codes: up to one day.
- Signed-in sessions: 90 days from sign-in, or until you sign out.
- Crash reports and server error records: 30 days.
- Usage records: 400 days. Daily totals that don't identify anyone are kept longer.
- The iPhone waitlist: until we've sent the email saying the iPhone app is ready, and two years at most. Write to info@babillard.app to be removed sooner.
- Reports, including any messages shared with them, and moderation history: two years after the case closes.
- A banned person's email address: for as long as the ban lasts, so they can't sign up again.
- If someone blocked you and you delete your account: their block, and a code made from your email address. The code isn't your address, but we can check whether a given address matches it. If you sign up again with that address, the blocks move to your new account and the code is dropped, so deleting and rejoining can't be used to reach someone who blocked you. The code is also dropped once no block on you remains.
- Everything else: until you delete your account, or after two years without using the app. We email you 30 days before deleting an inactive account.

## Deleting your account

Go to You, then Delete account. That removes your email address, date of birth, profile, photo, swipes, your place on waiting lists for groups, messages, meetup answers, invites and takeaways, the blocks you made, notification tokens, and usage records. A record with an ID and no name, profile or contact details stays behind so that other people's conversations keep working. If someone blocked you, that record also keeps their block and the email code described above. Our host's backups can hold deleted data for up to 30 days, and we can't reach screenshots or anything else people saved.

Reports made about you stay for the period above, so that deleting an account can't erase a safety record.

## Your rights

You can change most of your information yourself under Edit profile. You can also ask for a copy of it, ask us to correct or delete it, and ask how the app's ranking affected what you saw. Write to privacy@babillard.app, and we'll answer within 30 days.

## Age

Babillard is for people 18 and over. If we learn that someone is younger, we'll close the account.

## Security

We encrypt traffic between the app and our servers and store sign-in codes and session tokens only in a form that can't be turned back into them. No system is perfectly secure. If a breach creates a real risk of harm to you, we'll tell you and the authorities.

## Changes

If we change this policy in a way that matters, we'll tell you in the app or by email before it takes effect.`;

const termsEn = `# Terms of use

Last updated: November 18, 2026

These terms are an agreement between you and Daniel Thorp, who runs Babillard. By ticking the box when you sign up, you accept them and our Privacy policy. If you don't agree, don't use the app.

## Who can use it

You must be 18 or older, and you can only have one account. Give your real date of birth and a name people can know you by. You can't use the app if we've banned you.

## How to behave

You can disagree with anyone about anything. That's the point. We have zero tolerance for abuse and objectionable content. You can't:

- Harass, threaten, or demean people, including for who they are.
- Pressure anyone to meet, or into anything when you do.
- Pretend to be someone else.
- Send spam, advertise, or recruit for a business.
- Post sexual content, or anything illegal.
- Share intimate images of anyone without their consent.
- Post or share anything that sexualizes or endangers a minor.
- Share someone's private information without their permission.
- Scrape the app, or interfere with how it runs.

## Meeting in person

The app exists to get people into the same room, so read this part. We don't run background checks, and we don't verify who people are beyond their email address. A verified school email only shows that someone can read mail at that school. You decide who to meet and you're responsible for your own safety. Meet in a public place the first time, tell a friend where you're going, and leave if something feels wrong. If you're in danger, call emergency services first, then report it to us.

## Your content

What you post stays yours. You give us a non-exclusive, worldwide, royalty-free licence to store it and show it to the people the app shows it to, for as long as it's on the service. A topic you suggest may stay in the app after you leave, without your name on it, and a moderator may edit it before approving it. Don't post anything you don't have the right to share.

## Moderation

You can report anyone from their profile or by long-pressing a message. We aim to act on reports within 24 hours, and first on anything involving a minor or intimate images shared without consent. Our Safety standards page has more. Moderators may warn you, remove content, or ban you, and they can do this without notice when safety is at stake. If you think we got it wrong, write to privacy@babillard.app and a person will look at it again. You can leave at any time by deleting your account.

## The service

Babillard is free right now. It's a young product, so features may change, and it may have outages or stop running. We'll give notice before shutting it down if we can.

## Limits on our responsibility

**If you live in Quebec, the limits in this section apply only as far as Quebec's Consumer Protection Act and Civil Code allow.** In particular, they don't limit liability for physical or moral injury, or for intentional or gross fault.

We provide the app "as is" and "as available", without warranties of any kind, express or implied, including merchantability, fitness for a particular purpose, and non-infringement. We don't promise that it will work without errors or that any match will go well. We aren't responsible for what users say or do, on the app or in person. To the extent the law allows, we aren't liable for indirect, incidental, special, consequential, or punitive damages, or for injury or loss caused by other users, and our total liability to you is limited to CAD $100.

## Governing law

**If you live in Quebec, the choice of Ontario law and courts below doesn't take away your right to Quebec's consumer protections or to bring a claim in Quebec.**

These terms are governed by the laws of the Province of Ontario and the federal laws of Canada that apply there. You and we submit to the exclusive jurisdiction of the courts of Ontario, unless mandatory consumer law where you live gives you other rights.

## Changes

If we change these terms in a way that matters, we'll tell you at least 30 days before they take effect, unless a safety or legal reason means it can't wait. If you don't accept a change, you can delete your account. If you keep using the app after a change takes effect, you accept it.

## Apple and Google

These terms are between you and us, not Apple or Google. They aren't responsible for the app, its content, or its support. If you got the app from the App Store, Apple may enforce these terms against you.

## Other terms

These terms and the Privacy policy are the whole agreement between you and us. If part of them can't be enforced, the rest still applies. If we don't enforce something, we haven't given up the right to. We may transfer these terms to a company that takes over Babillard. You can't transfer your account. The app, its name, and its design belong to us. Questions go to privacy@babillard.app.

## Credits

City data comes from GeoNames (geonames.org), licensed under Creative Commons Attribution 4.0.`;

const safetyEn = `# Safety standards

Last updated: November 18, 2026

Babillard is for adults who want to meet in person to talk about ideas. This page explains how we keep people safe, especially children, who aren't allowed on the app.

## Children

You must be 18 to use Babillard, and we ask for a date of birth at sign-up. We have zero tolerance for child sexual abuse and exploitation. Anything that sexualizes or endangers a minor gets the account banned. We report child sexual abuse material to Cybertip.ca and to police, as Canadian law requires. If we learn that someone is under 18, we close the account.

## Harmful content

We don't allow harassment, threats, hate, sexual content, intimate images shared without consent, or encouragement of self-harm or violence. People can only post a profile, suggest topics, send messages, and write a takeaway line after a meetup. Moderators review suggested topics and takeaway lines before anyone else sees them.

## Reporting and blocking

Anyone can report a person from their profile or by long-pressing a message, and can block anyone. We never tell someone who reported them. We aim to act on reports within 24 hours, and first on anything involving a minor, intimate images, or someone's safety. A person reviews every report. If we act against you and you think we got it wrong, write to privacy@babillard.app and a person will look at it again.

## Private messages

Messages are end-to-end encrypted, so we can't read or scan them. When someone reports a chat, their phone shares the reported message and the ones around it with us, and that's what moderators review.

## Meeting safely

We don't run background checks. Meet in a public place the first time, tell a friend where you're going, and leave if something feels wrong. If you're in danger, call emergency services first.

## Contact

Safety concerns, including anything involving a child: safety@babillard.app. Help for someone in crisis in Canada is at 9-8-8, by call or text. To report a child being exploited, go to Cybertip.ca.`;

const privacyFr = `# Politique de confidentialité

Dernière mise à jour: 29 décembre 2026

Babillard aide les gens à trouver des personnes près de chez eux qui veulent parler des mêmes sujets, puis à se rencontrer en personne. Dans cette politique, « nous » désigne l'exploitant de Babillard, nommé dans nos Conditions d'utilisation. Nous sommes établis au Canada. Notre responsable de la protection des renseignements personnels répond de la façon dont nous traitons vos renseignements. Adressez vos questions et demandes à privacy@babillard.app.

## Ce que nous recueillons

**Ce que vous nous donnez.** Votre adresse courriel, votre prénom, votre date de naissance, votre rôle, vos domaines d'intérêt, ce que vous recherchez, votre ville et votre campus. Une photo et une phrase à votre sujet sont facultatives.

**Ce que vous faites dans l'application.** Les sujets et les personnes que vous faites glisser, votre position sur les sujets de type question si vous en choisissez une, vos messages (chiffrés, donc illisibles pour nous), les rencontres que vous proposez et vos réponses, le fait que vous ayez invité quelqu'un à une rencontre, le fait qu'une rencontre a eu lieu si vous l'indiquez, vos réponses aux courtes questions qui la suivent, la phrase à retenir que vous écrivez s'il y a lieu, les sujets que vous suggérez, ainsi que les personnes que vous signalez ou bloquez.

**Renseignements sur l'appareil.** Un jeton de notification si vous autorisez les notifications, et la clé publique de chiffrement de votre téléphone. Votre adresse IP parvient à notre hébergeur à chaque requête, et nous l'utilisons pour limiter les abus à la connexion. Notre hébergeur conserve les journaux de requêtes, y compris les adresses IP, jusqu'à une semaine.

**Données d'utilisation.** Chaque jour où vous utilisez l'application, nous notons la date, votre identifiant de compte, votre plateforme (Android ou iPhone) ainsi que la version et la mise à jour de l'application. À partir de ces données et de celles décrites plus haut, nous comptons des totaux, comme le nombre de personnes qui utilisent l'application chaque jour, combien reviennent dans les semaines suivant leur inscription, combien de messages sont envoyés et quelles versions de l'application sont utilisées, pour voir si Babillard fonctionne et ce qu'il faut améliorer. Nous comptons les messages sans les lire ni noter qui les envoie. Ces données restent dans notre propre base de données. Nous n'utilisons dans l'application aucun service d'analyse tiers, aucun identifiant publicitaire et aucune adresse IP pour elles, et nous ne les communiquons ni ne les vendons. Nous conservons la donnée de chaque jour pendant 400 jours, ou jusqu'à la suppression de votre compte. Ensuite, il ne reste que des totaux qui ne permettent d'identifier personne.

**Rapports de plantage.** Si l'application plante, elle envoie le message d'erreur, la trace technique, le type d'écran affiché (pas son contenu), votre plateforme, le modèle et la version d'Android de votre téléphone, ainsi que la version et la mise à jour de l'application. Ces rapports ne contiennent ni identifiant de compte ni nom, et nous les supprimons après 30 jours. Dans de rares cas, un message d'erreur pourrait contenir du texte de l'écran affiché. Quand notre serveur rencontre une erreur imprévue, il conserve l'erreur et le type de requête, aussi sans identifiant de compte, pendant 30 jours.

**Visites du site.** Les pages de babillard.app chargent Cloudflare Web Analytics, qui enregistre la page visitée, la page qui y menait, votre navigateur, votre système d'exploitation, votre type d'appareil, votre pays et le temps de chargement de la page. Ce service ne dépose pas de témoins, et nous n'en voyons que des totaux.

**Liste d'attente iPhone.** Si vous vous inscrivez à la liste d'attente sur le site, nous gardons l'adresse courriel saisie et la langue de la page. Nous comptons les inscriptions pour décider s'il faut faire une version iPhone, et nous utilisons votre adresse une seule fois, pour vous dire qu'elle est prête. L'inscription ne crée pas de compte.

## Votre consentement

Vous acceptez cette politique en cochant la case à l'inscription. Certains renseignements que vous nous donnez sont sensibles: votre date de naissance, votre position sur les questions, et le fait que vous êtes ouvert ou ouverte aux rencontres amoureuses. Nous exigeons votre date de naissance parce que l'application est réservée aux adultes. Vous pouvez retirer votre consentement à tout moment en supprimant votre compte, puisque l'application ne peut pas fonctionner sans ces renseignements.

## Votre emplacement

Si vous touchez l'icône d'emplacement, l'application demande une seule fois votre emplacement approximatif au téléphone et choisit la ville la plus proche sur celui-ci. Vos coordonnées n'atteignent jamais nos serveurs, seule la ville retenue nous parvient. Vous pouvez aussi chercher une ville vous-même.

## Ce que les autres voient

Les personnes de votre ville qui partagent un sujet avec vous peuvent voir votre prénom, votre âge, votre photo, votre phrase de présentation, votre rôle, votre campus, vos domaines, ce que vous recherchez et les sujets en commun. Si vous avez vérifié un courriel scolaire, elles le voient, mais pas l'adresse.

Les autres ne voient jamais votre date de naissance ni votre adresse courriel, seulement votre âge. Votre position sur une question n'est jamais présentée comme la vôtre, et vous pouvez la changer ou l'effacer dans Vos sujets. Les membres d'un groupe peuvent voir combien de ses membres de départ ont donné chaque position, mais seulement s'ils ne sont pas tous du même avis et qu'aucune position n'a été donnée par une seule personne, pour qu'aucune réponse ne puisse être attribuée à quelqu'un. Les gens de votre ville peuvent voir des pourcentages pour une question lorsqu'au moins 10 personnes ont répondu et qu'elles ne sont pas toutes du même avis.

Les personnes d'une conversation peuvent voir vos messages et votre profil. Toute personne qui a le lien de partage d'une rencontre peut en voir le sujet, l'heure et le lieu, mais pas qui y va. Vos réponses sur le déroulement d'une rencontre ne paraissent qu'en pourcentages pour son sujet, une fois qu'au moins 5 personnes ont répondu. Si l'équipe de modération approuve une phrase à retenir que vous avez écrite, elle paraît sur la page publique du sujet, sans votre nom. Cette page indique aussi combien de personnes ont choisi le sujet, à partir de 5, mais pas qui. Si vous signalez quelqu'un, nous ne lui disons pas que c'est vous.

## Comment nous les utilisons

Nous utilisons vos renseignements pour vous connecter, vous montrer des sujets et des personnes, former des jumelages et des groupes, livrer les messages, vous rappeler les rencontres, assurer la sécurité, corriger les problèmes et mesurer l'utilisation de l'application. Votre date de naissance confirme que vous avez 18 ans ou plus et donne l'âge affiché sur votre profil. Si vous indiquez les âges des personnes que vous voulez rencontrer, nous ne vous suggérons que des personnes dans cette tranche dont la propre tranche vous inclut, et nous privilégions des âges semblables pour former les groupes. Quand un groupe se forme autour d'une question et que tous ses membres qui ont répondu ont donné la même réponse, nous remplaçons son membre le plus récent par une personne en attente qui a répondu autrement, s'il y en a une. Nous ne vendons pas vos renseignements et nous n'affichons pas de publicité.

## Comment nous choisissons ce que vous voyez

L'application classe automatiquement les sujets et les personnes selon vos domaines, les sujets que vous choisissez, ce que vous recherchez, votre campus, votre âge et le nombre de personnes à proximité qui ont choisi un sujet. Les décisions de modération sont prises par une personne, pas par l'application.

## Vos messages

Les messages sont chiffrés de bout en bout. Seuls les téléphones des personnes d'une conversation peuvent les lire. Nous ne le pouvons pas, et nous ne pourrions donc pas les remettre même si on nous le demandait. Nous pouvons voir avec qui vous discutez et quand.

Les heures et lieux des rencontres, ainsi que les notes ajoutées par l'application, ne sont pas chiffrés, parce que nous les utilisons pour les rappels et les liens de partage. Les phrases à retenir ne le sont pas non plus, parce que l'équipe de modération lit chacune avant qu'elle puisse être affichée.

Si vous signalez quelqu'un depuis une conversation, votre téléphone nous transmet automatiquement le message signalé et jusqu'à cinq messages de chaque côté, ou les dix derniers si vous avez signalé depuis son profil dans cette conversation, pour que l'équipe de modération les examine. Vous ne choisissez pas lesquels. Si aucun ne vient de la personne signalée, il n'en transmet aucun. Nous conservons ce texte avec le signalement.

Si vous vous connectez sur un nouveau téléphone ou réinstallez l'application, elle ne pourra pas lire les anciens messages, sauf si vous restaurez une sauvegarde. Une sauvegarde est un fichier que vous choisissez d'enregistrer, protégé par une phrase secrète que nous ne voyons jamais.

L'écran À propos de chaque conversation affiche un code de sécurité à comparer en personne, pour vérifier que personne d'autre n'a été ajouté.

## Courriels et notifications

Nous vous écrivons seulement pour vous connecter, et au sujet de la sécurité ou de votre compte. Les notifications vous informent des jumelages, des messages, des nouveaux groupes et des rencontres. Vous pouvez mettre une conversation en sourdine dans l'application, ou désactiver les notifications dans les réglages du téléphone. Nous n'envoyons pas de marketing.

## Avec qui nous les partageons

Nous faisons appel à ces entreprises pour faire fonctionner le service, et seulement à cette fin:

- Cloudflare héberge l'application, la base de données, les messages chiffrés et les photos, et compte les visites du site.
- Amazon Web Services envoie les courriels de connexion et de modération, et traite donc votre adresse courriel.
- Expo, Google et Apple livrent les notifications, et traitent donc le jeton de votre appareil et le texte de la notification, qui indique qui vous a écrit mais pas ce qui a été écrit.
${AI}

Ces entreprises peuvent traiter des renseignements à l'extérieur du Canada, y compris aux États-Unis, où d'autres lois s'appliquent. Nous communiquons aussi des renseignements si la loi l'exige, ou si nous croyons que c'est nécessaire pour protéger quelqu'un d'un préjudice grave. Si Babillard passe à une société ou à un nouveau propriétaire, vos renseignements suivent sous cette politique, et nous vous en informerons.

## Combien de temps nous les conservons

- Codes de connexion: jusqu'à un jour.
- Sessions: 90 jours après la connexion, ou jusqu'à la déconnexion.
- Rapports de plantage et erreurs du serveur: 30 jours.
- Données d'utilisation: 400 jours. Les totaux quotidiens qui ne permettent d'identifier personne sont conservés plus longtemps.
- Liste d'attente iPhone: jusqu'à l'envoi du courriel annonçant l'application iPhone, et deux ans au plus. Écrivez à info@babillard.app pour retirer votre adresse plus tôt.
- Signalements, y compris les messages transmis, et historique de modération: deux ans après la fermeture du dossier.
- Adresse courriel d'une personne bannie: tant que dure le bannissement, pour l'empêcher de se réinscrire.
- Si quelqu'un vous a bloqué et que vous supprimez votre compte: son blocage, et un code tiré de votre adresse courriel. Ce code n'est pas votre adresse, mais nous pouvons vérifier si une adresse donnée y correspond. Si vous vous réinscrivez avec cette adresse, les blocages passent à votre nouveau compte et le code est supprimé, pour que supprimer son compte et se réinscrire ne permette pas de joindre quelqu'un qui vous a bloqué. Le code est aussi supprimé dès qu'il ne reste plus aucun blocage contre vous.
- Tout le reste: jusqu'à la suppression de votre compte, ou après deux ans sans utiliser l'application. Nous vous écrivons 30 jours avant de supprimer un compte inactif.

## Supprimer votre compte

Allez à Vous, puis Supprimer le compte. Cela retire votre adresse courriel, votre date de naissance, votre profil, votre photo, vos glissements, votre place sur les listes d'attente des groupes, vos messages, vos réponses, invitations et phrases à retenir liées aux rencontres, les blocages que vous avez faits, vos jetons de notification et vos données d'utilisation. Un dossier avec un identifiant, sans nom, profil ni coordonnées, subsiste pour que les conversations des autres continuent de fonctionner. Si quelqu'un vous a bloqué, ce dossier garde aussi son blocage et le code tiré de votre courriel décrit plus haut. Les sauvegardes de notre hébergeur peuvent contenir des données supprimées jusqu'à 30 jours, et nous n'avons pas accès aux captures d'écran ni à ce que d'autres ont enregistré.

Les signalements vous concernant sont conservés pendant la période indiquée ci-dessus, afin que la suppression d'un compte n'efface pas un dossier de sécurité.

## Vos droits

Vous pouvez modifier la plupart de vos renseignements vous-même dans Modifier le profil. Vous pouvez aussi en demander une copie, demander de les corriger ou de les supprimer, et demander comment le classement de l'application a influencé ce que vous avez vu. Écrivez à privacy@babillard.app. Nous répondrons dans un délai de 30 jours.

## Âge

Babillard est réservé aux personnes de 18 ans et plus. Si nous apprenons qu'une personne est plus jeune, nous fermerons le compte.

## Sécurité

Nous chiffrons les échanges entre l'application et nos serveurs, et nous ne conservons les codes de connexion et les jetons de session que sous une forme qui ne permet pas de les retrouver. Aucun système n'est parfaitement sûr. Si une atteinte crée un risque réel de préjudice pour vous, nous vous en informerons, ainsi que les autorités.

## Changements

Si nous modifions cette politique de façon importante, nous vous en informerons dans l'application ou par courriel avant son entrée en vigueur.`;

const termsFr = `# Conditions d'utilisation

Dernière mise à jour: 18 novembre 2026

Ces conditions constituent une entente entre vous et Daniel Thorp, qui exploite Babillard. En cochant la case à l'inscription, vous les acceptez, ainsi que notre Politique de confidentialité. Si vous n'êtes pas d'accord, n'utilisez pas l'application.

## Qui peut l'utiliser

Vous devez avoir 18 ans ou plus, et vous ne pouvez avoir qu'un seul compte. Donnez votre vraie date de naissance et un nom par lequel on peut vous connaître. Vous ne pouvez pas utiliser l'application si nous vous avons banni.

## Comment se comporter

Vous pouvez être en désaccord avec n'importe qui sur n'importe quoi. C'est le but. Nous ne tolérons ni les abus ni les contenus répréhensibles. Il est interdit de:

- Harceler, menacer ou rabaisser des gens, notamment pour ce qu'ils sont.
- Faire pression sur quelqu'un pour une rencontre, ou pour quoi que ce soit lors d'une rencontre.
- Se faire passer pour quelqu'un d'autre.
- Envoyer du pourriel, faire de la publicité ou recruter pour une entreprise.
- Publier du contenu sexuel ou tout contenu illégal.
- Partager des images intimes d'une personne sans son consentement.
- Publier ou partager quoi que ce soit qui sexualise ou met en danger une personne mineure.
- Partager les renseignements privés d'une personne sans sa permission.
- Extraire des données de l'application ou nuire à son fonctionnement.

## Se rencontrer en personne

L'application existe pour réunir des gens dans une même pièce, alors lisez bien ceci. Nous ne faisons pas de vérification des antécédents et nous ne vérifions l'identité des gens que par leur adresse courriel. Un courriel scolaire vérifié montre seulement qu'une personne peut lire le courrier de cet établissement. Vous décidez qui rencontrer et vous êtes responsable de votre sécurité. Rencontrez-vous dans un lieu public la première fois, dites à quelqu'un où vous allez, et partez si quelque chose ne va pas. Si vous êtes en danger, appelez d'abord les services d'urgence, puis signalez-le-nous.

## Votre contenu

Ce que vous publiez vous appartient. Vous nous accordez une licence non exclusive, mondiale et gratuite pour le stocker et le montrer aux personnes à qui l'application le montre, tant qu'il se trouve sur le service. Un sujet que vous suggérez peut rester dans l'application après votre départ, sans votre nom, et l'équipe de modération peut le modifier avant de l'approuver. Ne publiez rien que vous n'avez pas le droit de partager.

## Modération

Vous pouvez signaler quelqu'un depuis son profil ou en appuyant longuement sur un message. Nous visons à donner suite aux signalements dans les 24 heures, en priorité pour ce qui concerne une personne mineure ou des images intimes partagées sans consentement. Notre page Normes de sécurité en dit plus. L'équipe de modération peut vous avertir, retirer du contenu ou vous bannir, et elle peut le faire sans préavis lorsque la sécurité est en jeu. Si vous pensez que nous avons fait erreur, écrivez à privacy@babillard.app et une personne réexaminera la décision. Vous pouvez partir à tout moment en supprimant votre compte.

## Le service

Babillard est gratuit pour l'instant. C'est un jeune produit: ses fonctions peuvent changer, il peut connaître des pannes ou cesser de fonctionner. Si possible, nous donnerons un préavis avant de le fermer.

## Limites de notre responsabilité

**Si vous habitez au Québec, les limites de cette section s'appliquent uniquement dans la mesure permise par la Loi sur la protection du consommateur et le Code civil du Québec.** En particulier, elles ne limitent pas la responsabilité pour un préjudice corporel ou moral, ni pour une faute intentionnelle ou lourde.

Nous fournissons l'application « telle quelle » et « selon sa disponibilité », sans garantie d'aucune sorte, expresse ou implicite, y compris de qualité marchande, d'adaptation à un usage particulier et d'absence de contrefaçon. Nous ne promettons pas qu'elle fonctionnera sans erreur ni qu'un jumelage se passera bien. Nous ne sommes pas responsables de ce que les utilisateurs disent ou font, dans l'application ou en personne. Dans la mesure permise par la loi, nous ne sommes pas responsables des dommages indirects, accessoires, spéciaux, consécutifs ou punitifs, ni des blessures ou pertes causées par d'autres utilisateurs, et notre responsabilité totale envers vous est limitée à 100 $ CA.

## Droit applicable

**Si vous habitez au Québec, le choix du droit et des tribunaux de l'Ontario ci-dessous ne vous prive pas de vos protections de consommateur au Québec ni du droit d'y intenter un recours.**

Ces conditions sont régies par les lois de la province de l'Ontario et les lois fédérales du Canada qui s'y appliquent. Vous et nous nous soumettons à la compétence exclusive des tribunaux de l'Ontario, à moins que le droit impératif de la consommation de votre lieu de résidence ne vous accorde d'autres droits.

## Changements

Si nous modifions ces conditions de façon importante, nous vous en informerons au moins 30 jours avant leur entrée en vigueur, sauf si une raison de sécurité ou une raison juridique ne permet pas d'attendre. Si vous n'acceptez pas un changement, vous pouvez supprimer votre compte. Si vous continuez d'utiliser l'application après l'entrée en vigueur d'un changement, vous l'acceptez.

## Apple et Google

Ces conditions vous lient à nous, et non à Apple ou à Google. Ces entreprises ne sont pas responsables de l'application, de son contenu ni de son soutien. Si vous avez obtenu l'application dans l'App Store, Apple peut faire respecter ces conditions à votre égard.

## Autres conditions

Ces conditions et la Politique de confidentialité constituent l'entente complète entre vous et nous. Si une partie ne peut être appliquée, le reste demeure en vigueur. Si nous ne faisons pas respecter une disposition, nous ne renonçons pas à ce droit. Nous pouvons céder ces conditions à une société qui reprend Babillard. Vous ne pouvez pas céder votre compte. L'application, son nom et sa conception nous appartiennent. Adressez vos questions à privacy@babillard.app.

## Mentions

Les données sur les villes proviennent de GeoNames (geonames.org), sous licence Creative Commons Attribution 4.0.`;

const safetyFr = `# Normes de sécurité

Dernière mise à jour: 18 novembre 2026

Babillard s'adresse aux adultes qui veulent se rencontrer en personne pour parler d'idées. Cette page explique comment nous assurons la sécurité des gens, en particulier des enfants, qui ne sont pas admis sur l'application.

## Enfants

Il faut avoir 18 ans pour utiliser Babillard, et nous demandons une date de naissance à l'inscription. Nous ne tolérons aucune exploitation ni aucun abus sexuels d'enfants. Tout contenu qui sexualise ou met en danger une personne mineure entraîne le bannissement du compte. Nous signalons le matériel d'abus pédosexuels à Cyberaide.ca et à la police, comme l'exige la loi canadienne. Si nous apprenons qu'une personne a moins de 18 ans, nous fermons le compte.

## Contenu préjudiciable

Nous n'acceptons pas le harcèlement, les menaces, la haine, le contenu sexuel, les images intimes partagées sans consentement, ni l'incitation à l'automutilation ou à la violence. Les gens peuvent seulement publier un profil, suggérer des sujets, envoyer des messages et écrire une phrase à retenir après une rencontre. L'équipe de modération examine les sujets suggérés et les phrases à retenir avant que d'autres les voient.

## Signaler et bloquer

Chacun peut signaler une personne depuis son profil ou en appuyant longuement sur un message, et peut bloquer qui il veut. Nous ne disons jamais à une personne qui l'a signalée. Nous visons à donner suite aux signalements dans les 24 heures, en priorité pour ce qui concerne une personne mineure, des images intimes ou la sécurité de quelqu'un. Une personne examine chaque signalement. Si nous prenons une mesure contre vous et que vous pensez que nous avons fait erreur, écrivez à privacy@babillard.app et une personne réexaminera la décision.

## Messages privés

Les messages sont chiffrés de bout en bout: nous ne pouvons ni les lire ni les analyser. Lorsqu'une personne signale une conversation, son téléphone nous transmet le message signalé et ceux qui l'entourent, et c'est ce que l'équipe de modération examine.

## Se rencontrer en sécurité

Nous ne faisons pas de vérification des antécédents. Rencontrez-vous dans un lieu public la première fois, dites à quelqu'un où vous allez, et partez si quelque chose ne va pas. Si vous êtes en danger, appelez d'abord les services d'urgence.

## Nous joindre

Préoccupations de sécurité, y compris tout ce qui concerne un enfant: safety@babillard.app. Au Canada, de l'aide en cas de crise est offerte au 9-8-8, par appel ou texto. Pour signaler l'exploitation d'un enfant, rendez-vous sur Cyberaide.ca.`;

const LEGAL_TEXT: Record<LegalPage, Record<Language, string>> = {
  privacy: { en: privacyEn, fr: privacyFr },
  terms: { en: termsEn, fr: termsFr },
  safety: { en: safetyEn, fr: safetyFr },
};

/** A page's text, naming only the AI provider in use. With none, the policy leaves that entry out. */
export function legalText(page: LegalPage, language: Language, provider: AiProvider | null): string {
  return LEGAL_TEXT[page][language].replace(`${AI}\n`, provider ? `${AI_ENTRY[provider][language]}\n` : "");
}
