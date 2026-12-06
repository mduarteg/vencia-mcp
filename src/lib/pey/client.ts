/**
 * Typed client for the pey API (https://docs.pey.mx/openapi.json, v2026-10-20).
 *
 * - Amounts in and out are integer cents; pey speaks MXN with 2 decimals.
 * - Only 429 (CALL_LIMIT_REACHED) and 503 (SERVICE_UNAVAILABLE) are retried, at most twice.
 *   Network errors, timeouts and other statuses are never retried: a blind retry of
 *   POST /codi/pn could send a second real charge request to a phone.
 * - Errors never include the API key or response bodies with payer data.
 */
import { z } from "zod";

export const PEY_BASE_URL = "https://api.pey.mx";
export const MAX_RETRIES = 2;
const RETRY_DELAYS_MS = [500, 1500];
const REQUEST_TIMEOUT_MS = 15_000;
export const MAX_TRANSACTION_PAGES = 50;

/** pey identifiers (bank accounts, transactions) are ULIDs: 26 Crockford base32 chars. */
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/i;
export function isUlid(value: string): boolean {
  return ULID_RE.test(value);
}

// ---------- money ----------

function assertCents(cents: number, field: string): void {
  if (!Number.isSafeInteger(cents)) throw new PeyValidationError(`${field} must be an integer number of cents`);
}

/** Integer cents → MXN number with 2 decimals (12345 → 123.45). */
export function centsToMxn(cents: number): number {
  assertCents(cents, "amount");
  return Number((cents / 100).toFixed(2));
}

/** MXN number from pey → integer cents (102.5 → 10250). */
export function mxnToCents(mxn: number): number {
  return Math.round(mxn * 100);
}

// ---------- errors ----------

export class PeyValidationError extends Error {
  override name = "PeyValidationError";
}

/** pey answered with a non-2xx status. */
export class PeyApiError extends Error {
  override name = "PeyApiError";
  constructor(
    readonly status: number,
    readonly type: string | undefined,
    readonly requestId: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

/** pey answered 2xx but the body does not match the expected shape. */
export class PeyResponseError extends Error {
  override name = "PeyResponseError";
}

// ---------- response schemas ----------

const amountBreakdownSchema = z.looseObject({
  base: z.number().optional(),
  tip: z.number().optional(),
  fee: z.number().optional(),
});

const transactionSchema = z
  .looseObject({
    id: z.string().min(1),
    status: z.string(), // PENDING | PAID per spec; kept open so a new value doesn't break listings
    amount: z.number(),
    amountBreakdown: amountBreakdownSchema.optional(),
    currency: z.string().optional(),
    paymentMethod: z.string().optional(),
    payableType: z.string().optional(),
    payableId: z.string().optional(),
    description: z.string().optional(),
    applicationFee: z.number().optional(),
    dateCreated: z.number().int().optional(),
    datePaid: z.number().int().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .transform((t) => ({ ...t, amountCents: mxnToCents(t.amount) }));

export type PeyTransaction = z.output<typeof transactionSchema>;

const createQrResponseSchema = z.looseObject({
  id: z.string().min(1),
  qrString: z.string().min(1),
  qrImage: z.string().nullable().optional(),
});
export type CreateQrResult = z.output<typeof createQrResponseSchema>;

const sendPushResponseSchema = z.looseObject({
  transactionId: z.string().min(1),
  codiId: z.string().min(1),
});
export type SendPushResult = z.output<typeof sendPushResponseSchema>;

const transactionPageSchema = z.looseObject({
  items: z.array(transactionSchema),
  nextToken: z.string().nullable().optional(),
});

export const CODI_STATUSES = ["PENDING", "PROCESSING", "ACTIVE", "ERROR"] as const;
const bankAccountSchema = z.looseObject({
  id: z.string().optional(),
  alias: z.string().optional(),
  codiStatus: z.enum(CODI_STATUSES),
  errorMessage: z.string().optional(),
  dateCreated: z.number().int().optional(),
});
export type PeyBankAccount = z.output<typeof bankAccountSchema>;

const errorBodySchema = z.object({
  error: z.object({
    message: z.string().optional(),
    type: z.string().optional(),
    requestId: z.string().optional(),
  }),
});

// ---------- request validation ----------

type Metadata = Record<string, string | number | boolean | null>;

function validateMetadata(metadata: Metadata | undefined): void {
  if (!metadata) return;
  const entries = Object.entries(metadata);
  if (entries.length > 50) throw new PeyValidationError("metadata allows at most 50 pairs");
  for (const [key, value] of entries) {
    if (key.length > 40) throw new PeyValidationError(`metadata key too long: ${key.slice(0, 40)}…`);
    const t = typeof value;
    if (value !== null && t !== "string" && t !== "number" && t !== "boolean") {
      throw new PeyValidationError(`metadata value for ${key} must be scalar`);
    }
    if (String(value).length > 500) throw new PeyValidationError(`metadata value for ${key} exceeds 500 chars`);
  }
}

function validateNumRef(numRef: string | undefined): void {
  if (numRef !== undefined && !/^[0-9]{1,7}$/.test(numRef)) {
    throw new PeyValidationError("numRef must be 1 to 7 digits");
  }
}

function validateConcept(concept: string | undefined): void {
  if (concept !== undefined && concept.length > 40) throw new PeyValidationError("concept allows at most 40 chars");
}

export interface CreateQrInput {
  /** 0 lets the payer type the amount. */
  amountCents: number;
  concept?: string;
  /** 0 = never expires; otherwise at least 360. */
  expirationSeconds?: number;
  numRef?: string;
  generateImage?: boolean;
  metadata?: Metadata;
  bankAccountId?: string;
}

export const PUSH_MAX_CENTS = 100_000_000; // 1,000,000 MXN
export const PUSH_DEFAULT_EXPIRATION_S = 3600;

export interface SendPushInput {
  amountCents: number;
  phone10: string;
  concept?: string;
  /** At least 360; defaults to 3600 (pey's own default is only 360). */
  expirationSeconds?: number;
  numRef?: string;
  metadata?: Metadata;
  bankAccountId?: string;
}

// ---------- client ----------

export interface PeyClientOptions {
  apiKey: string;
  baseUrl?: string;
  /** Default receiving account for QR and push; omitted → the account linked to the API key. */
  bankAccountId?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export type PeyClient = ReturnType<typeof createPeyClient>;

export function createPeyClient(opts: PeyClientOptions) {
  if (!opts.apiKey) throw new PeyValidationError("pey API key is missing");
  if (opts.bankAccountId && !isUlid(opts.bankAccountId)) {
    throw new PeyValidationError("bankAccountId must be a pey ULID (26 chars), as returned by POST /bank-account");
  }
  const baseUrl = (opts.baseUrl ?? PEY_BASE_URL).replace(/\/+$/, "");
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  async function request<S extends z.ZodType>(
    method: "GET" | "POST",
    path: string,
    schema: S,
    body?: unknown,
  ): Promise<z.output<S>> {
    for (let attempt = 0; ; attempt++) {
      const res = await doFetch(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${opts.apiKey}`,
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (res.ok) {
        let json: unknown;
        try {
          json = await res.json();
        } catch {
          throw new PeyResponseError(`${method} ${path}: response is not JSON`);
        }
        const parsed = schema.safeParse(json);
        if (!parsed.success) {
          const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
          throw new PeyResponseError(`${method} ${path}: unexpected response shape (${issues})`);
        }
        return parsed.data;
      }

      if ((res.status === 429 || res.status === 503) && attempt < MAX_RETRIES) {
        await res.body?.cancel();
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }

      let type: string | undefined;
      let requestId: string | undefined;
      let detail: string | undefined;
      try {
        const err = errorBodySchema.safeParse(await res.json());
        if (err.success) ({ type, requestId, message: detail } = err.data.error);
      } catch {
        // body not JSON; keep status only
      }
      const suffix = [type, detail, requestId && `requestId=${requestId}`].filter(Boolean).join(" · ");
      throw new PeyApiError(res.status, type, requestId, `${method} ${path} → ${res.status}${suffix ? ` (${suffix})` : ""}`);
    }
  }

  async function paginate(path: string, label: string, maxPages = MAX_TRANSACTION_PAGES): Promise<PeyTransaction[]> {
    const items: PeyTransaction[] = [];
    const seen = new Set<string>();
    let token: string | null | undefined;
    for (let page = 0; page < maxPages; page++) {
      const qs = token ? `?nextToken=${encodeURIComponent(token)}` : "";
      const res = await request("GET", `${path}${qs}`, transactionPageSchema);
      items.push(...res.items);
      token = res.nextToken;
      if (!token) return items;
      if (seen.has(token)) throw new PeyResponseError(`${label}: pey returned a repeated nextToken`);
      seen.add(token);
    }
    throw new PeyResponseError(`${label}: more than ${maxPages} pages`);
  }

  return {
    /** POST /codi/qr — creates a CoDi QR. It can be paid many times until it expires. */
    async createQr(input: CreateQrInput): Promise<CreateQrResult> {
      assertCents(input.amountCents, "amountCents");
      if (input.amountCents < 0) throw new PeyValidationError("amountCents must be >= 0");
      const exp = input.expirationSeconds;
      if (exp !== undefined && (!Number.isInteger(exp) || exp < 0 || (exp > 0 && exp < 360))) {
        throw new PeyValidationError("QR expiration must be 0 or at least 360 seconds");
      }
      validateConcept(input.concept);
      validateNumRef(input.numRef);
      validateMetadata(input.metadata);
      const bankAccountId = input.bankAccountId ?? opts.bankAccountId;
      return request("POST", "/codi/qr", createQrResponseSchema, {
        amount: centsToMxn(input.amountCents),
        ...(input.concept !== undefined && { concept: input.concept }),
        ...(exp !== undefined && { expiration: exp }),
        ...(input.numRef !== undefined && { numRef: input.numRef }),
        ...(input.generateImage !== undefined && { generateImage: input.generateImage }),
        ...(input.metadata !== undefined && { metadata: input.metadata }),
        ...(bankAccountId && { bankAccountId }),
      });
    },

    /** POST /codi/pn — sends a CoDi push charge request to a phone. Never retried on network errors. */
    async sendPush(input: SendPushInput): Promise<SendPushResult> {
      assertCents(input.amountCents, "amountCents");
      if (input.amountCents <= 0 || input.amountCents > PUSH_MAX_CENTS) {
        throw new PeyValidationError("push amount must be > 0 and <= 1,000,000 MXN");
      }
      if (!/^[0-9]{10}$/.test(input.phone10)) throw new PeyValidationError("phone must be 10 digits");
      const exp = input.expirationSeconds ?? PUSH_DEFAULT_EXPIRATION_S;
      if (!Number.isInteger(exp) || exp < 360) throw new PeyValidationError("push expiration must be at least 360 seconds");
      validateConcept(input.concept);
      validateNumRef(input.numRef);
      validateMetadata(input.metadata);
      const bankAccountId = input.bankAccountId ?? opts.bankAccountId;
      return request("POST", "/codi/pn", sendPushResponseSchema, {
        amount: centsToMxn(input.amountCents),
        phoneNumber: input.phone10,
        expiration: exp,
        ...(input.concept !== undefined && { concept: input.concept }),
        ...(input.numRef !== undefined && { numRef: input.numRef }),
        ...(input.metadata !== undefined && { metadata: input.metadata }),
        ...(bankAccountId && { bankAccountId }),
      });
    },

    /** GET /transaction/{id} — includes payableType/payableId, which webhooks lack. */
    async getTransaction(id: string): Promise<PeyTransaction> {
      if (!id) throw new PeyValidationError("transaction id is required");
      return request("GET", `/transaction/${encodeURIComponent(id)}`, transactionSchema);
    },

    /**
     * GET /transaction/api-key — every transaction of the API key, newest first,
     * following nextToken up to maxPages (guards against a token that never ends).
     */
    listTransactions(options: { maxPages?: number } = {}): Promise<PeyTransaction[]> {
      return paginate("/transaction/api-key", "listTransactions", options.maxPages);
    },

    /** GET /transaction/codi/qr/{id} — payments of one QR (20 per page, newest first), following nextToken. */
    listQrTransactions(qrId: string, options: { maxPages?: number } = {}): Promise<PeyTransaction[]> {
      if (!qrId) throw new PeyValidationError("QR id is required");
      return paginate(`/transaction/codi/qr/${encodeURIComponent(qrId)}`, "listQrTransactions", options.maxPages);
    },

    /** GET /bank-account/{id} — CoDi registration status of the receiving account. */
    async getAccount(id: string | undefined = opts.bankAccountId): Promise<PeyBankAccount> {
      if (!id) throw new PeyValidationError("bank account id is required (PEY_BANK_ACCOUNT_ID)");
      return request("GET", `/bank-account/${encodeURIComponent(id)}`, bankAccountSchema);
    },
  };
}

/** Client from PEY_API_KEY / PEY_BANK_ACCOUNT_ID. Server-only: never import from client components. */
export function peyFromEnv(overrides: Partial<PeyClientOptions> = {}): PeyClient {
  return createPeyClient({
    apiKey: process.env.PEY_API_KEY ?? "",
    bankAccountId: process.env.PEY_BANK_ACCOUNT_ID || undefined,
    ...overrides,
  });
}
