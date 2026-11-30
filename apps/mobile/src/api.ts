import { languageTag, t } from "./i18n";

export const BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? "http://10.0.2.2:8787";

let CLIENT_HEADERS: Record<string, string> = {};

/**
 * Lets the server count active people by app version, over-the-air update and platform. Nothing that identifies the phone.
 * Set once at startup. `updateId` is "embedded" when the app runs the update built into the install.
 */
export function setClientInfo(appVersion: string, platform: string, updateId: string): void {
  CLIENT_HEADERS = { "x-app-version": appVersion, "x-platform": platform, ...(updateId ? { "x-update-id": updateId } : {}) };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

let sessionToken: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setSessionToken(token: string | null): void {
  sessionToken = token;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

/** A request on a dead connection can otherwise hang for minutes before the phone gives up on it. */
const DEFAULT_TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 90_000;

export interface RequestOptions {
  timeoutMs?: number;
}

/** fetch that gives up after `timeoutMs`. Giving up, like any other failure to connect, is the "network" error. */
async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch {
    throw new ApiError(0, "network");
  } finally {
    clearTimeout(timer);
  }
}

export async function request<T>(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  const response = await fetchWithTimeout(
    `${BASE_URL}${path}`,
    {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(sessionToken ? { authorization: `Bearer ${sessionToken}` } : {}),
        "accept-language": languageTag,
        ...CLIENT_HEADERS,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    options.timeoutMs,
  );
  const payload = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) {
    // A rejected code or link says nothing about the session this device already has.
    if (response.status === 401 && sessionToken && !path.startsWith("/auth/")) onUnauthorized?.();
    throw new ApiError(response.status, payload.error ?? "request_failed");
  }
  return payload as T;
}

export const api = {
  get: <T>(path: string, options?: RequestOptions) => request<T>("GET", path, undefined, options),
  post: <T>(path: string, body: unknown = {}, options?: RequestOptions) => request<T>("POST", path, body, options),
  put: <T>(path: string, body: unknown, options?: RequestOptions) => request<T>("PUT", path, body, options),
  delete: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>("DELETE", path, body, options),
};

export async function uploadAvatar(uri: string): Promise<void> {
  const file = await (await fetch(uri)).blob();
  const response = await fetchWithTimeout(
    `${BASE_URL}/me/avatar`,
    {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", ...(sessionToken ? { authorization: `Bearer ${sessionToken}` } : {}), ...CLIENT_HEADERS },
      body: file,
    },
    UPLOAD_TIMEOUT_MS,
  );
  if (!response.ok) throw new ApiError(response.status, "upload_failed");
}

/** React Native's WebSocket accepts headers as a third argument, which keeps the token out of URLs and logs. */
export function openConversationSocket(conversationId: string): WebSocket {
  const url = `${BASE_URL.replace(/^http/, "ws")}/conversations/${conversationId}/ws`;
  const Socket = WebSocket as unknown as new (url: string, protocols: undefined, options: { headers: Record<string, string> }) => WebSocket;
  return new Socket(url, undefined, { headers: { authorization: `Bearer ${sessionToken ?? ""}` } });
}

export function friendlyError(error: unknown): string {
  if (!(error instanceof ApiError)) return t("Something went wrong. Try again.", "Un problème est survenu. Réessayez.");
  const messages: Record<string, string> = {
    network: t("Can't reach Babillard. Check your connection.", "Impossible de joindre Babillard. Vérifiez votre connexion."),
    did_not_meet: t("Only people who met can answer these questions.", "Seules les personnes qui se sont rencontrées peuvent répondre à ces questions."),
    invalid_or_expired: t("That code didn't work. Check it, or ask for a new one.", "Ce code n'a pas fonctionné. Vérifiez-le ou demandez-en un nouveau."),
    use_link: t("Too many wrong codes for this email today. Tap the link in the email instead.", "Trop de codes erronés pour ce courriel aujourd'hui. Touchez plutôt le lien dans le courriel."),
    use_code: t("This link was asked for on another phone. Type the six-digit code from the email instead.", "Ce lien a été demandé sur un autre téléphone. Entrez plutôt le code à six chiffres du courriel."),
    account_unavailable: t("This account has been closed.", "Ce compte a été fermé."),
    under_age: t("Babillard is for people 18 and over.", "Babillard est réservé aux personnes de 18 ans et plus."),
    email_unavailable: t("Couldn't send the email. Try again in a minute.", "Impossible d'envoyer le courriel. Réessayez dans une minute."),
    too_many_attempts: t("Too many tries. Wait a minute and try again.", "Trop d'essais. Attendez une minute et réessayez."),
    wording_unavailable: t("Wording help isn't available right now.", "L'aide à la formulation n'est pas disponible pour l'instant."),
    too_many_submissions: t("That's the limit for today. Suggest more tomorrow.", "C'est la limite pour aujourd'hui. Suggérez-en d'autres demain."),
    too_many_reports: t("That's the limit for today. If you're in danger, call 911.", "C'est la limite pour aujourd'hui. Si vous êtes en danger, composez le 911."),
    invalid_request: t("Some of that isn't quite right. Check it and try again.", "Quelque chose ne va pas. Vérifiez et réessayez."),
    conversation_closed: t("This conversation has ended.", "Cette discussion est terminée."),
    starts_in_the_past: t("That time has already passed. Pick another.", "Cette heure est déjà passée. Choisissez-en une autre."),
    upload_failed: t("That photo didn't upload. Try a different one.", "Cette photo n'a pas pu être envoyée. Essayez-en une autre."),
    in_a_group: t("You're in a group on this topic. Leave the group from its chat first.", "Vous êtes dans un groupe sur ce sujet. Quittez d'abord le groupe depuis sa discussion."),
    already_matched: t("Too late to undo. It already made a match or a group.", "Trop tard pour annuler. Ce choix a déjà mené à un jumelage ou à un groupe."),
    undo_expired: t("Too late to undo.", "Trop tard pour annuler."),
    nothing_to_undo: t("Too late to undo.", "Trop tard pour annuler."),
  };
  return messages[error.code] ?? t("Something went wrong. Try again.", "Un problème est survenu. Réessayez.");
}
