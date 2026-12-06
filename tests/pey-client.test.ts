import { describe, expect, it, vi } from "vitest";
import {
  centsToMxn,
  createPeyClient,
  mxnToCents,
  PeyApiError,
  PeyResponseError,
  PeyValidationError,
} from "@/lib/pey/client";

// Fictitious values only (shapes taken from the examples in docs.pey.mx/openapi.json).
const API_KEY = "test-key";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function setup(...responses: Array<Response | Error>) {
  const queue = [...responses];
  const fetchMock = vi.fn<typeof fetch>(async () => {
    const next = queue.shift();
    if (!next) throw new Error("unexpected extra fetch call");
    if (next instanceof Error) throw next;
    return next;
  });
  const sleep = vi.fn(async () => {});
  const client = createPeyClient({ apiKey: API_KEY, fetch: fetchMock, sleep });
  const call = (i: number) => {
    const [url, init] = fetchMock.mock.calls[i];
    return {
      url: String(url),
      method: init?.method,
      headers: init?.headers as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
  };
  return { client, fetchMock, sleep, call };
}

const qrOk = { id: "AB12CD34EF", qrString: '{"TYP":1,"v":"01","ic":0,"IDC":"AB12CD34EF"}', qrImage: null };
const pushOk = { transactionId: "01HXYZTXN1234567890ABCDE00", codiId: "12345678901234567890" };
const tx = (id: string, amount = 102.5) => ({
  id,
  status: "PAID",
  amount,
  amountBreakdown: { base: 100, tip: 0, fee: 2.5 },
  currency: "MXN",
  paymentMethod: "CODI",
  payableType: "API_CODI_QR",
  payableId: "AB12CD34EF",
  dateCreated: 1704067200,
  datePaid: 1704067260,
});

describe("money conversion", () => {
  it("converts cents to MXN with 2 decimals", () => {
    expect(centsToMxn(1)).toBe(0.01);
    expect(centsToMxn(12345)).toBe(123.45);
    expect(centsToMxn(0)).toBe(0);
    expect(centsToMxn(100_000_000)).toBe(1_000_000);
  });

  it("converts MXN to cents without float drift", () => {
    expect(mxnToCents(0.01)).toBe(1);
    expect(mxnToCents(102.5)).toBe(10250);
    expect(mxnToCents(0.29)).toBe(29);
    expect(mxnToCents(0.07)).toBe(7);
    expect(mxnToCents(1234.56)).toBe(123456);
  });

  it("rejects non-integer cents", () => {
    expect(() => centsToMxn(1.5)).toThrow(PeyValidationError);
  });
});

describe("createQr", () => {
  it("posts MXN amount with auth header and parses 201", async () => {
    const { client, call } = setup(json(201, qrOk));
    const res = await client.createQr({
      amountCents: 0,
      concept: "Apartado de evento",
      expirationSeconds: 0,
      numRef: "1234567",
      generateImage: true,
      metadata: { job_id: "demo-1" },
    });
    expect(res.id).toBe("AB12CD34EF");
    expect(res.qrImage).toBeNull();
    const c = call(0);
    expect(c.url).toBe("https://api.pey.mx/codi/qr");
    expect(c.method).toBe("POST");
    expect(c.headers.Authorization).toBe(`Bearer ${API_KEY}`);
    expect(c.body).toEqual({
      amount: 0,
      concept: "Apartado de evento",
      expiration: 0,
      numRef: "1234567",
      generateImage: true,
      metadata: { job_id: "demo-1" },
    });
  });

  it("sends cents as MXN", async () => {
    const { client, call } = setup(json(201, qrOk));
    await client.createQr({ amountCents: 12345 });
    expect(call(0).body).toEqual({ amount: 123.45 });
  });

  it("uses the default bank account when configured", async () => {
    const fetchMock = vi.fn(async () => json(201, qrOk));
    const client = createPeyClient({ apiKey: API_KEY, bankAccountId: "01JBAVWE4NS5TGXHWGMX3KH23Q", fetch: fetchMock });
    await client.createQr({ amountCents: 1 });
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(String(init.body)).bankAccountId).toBe("01JBAVWE4NS5TGXHWGMX3KH23Q");
  });

  it.each([
    [{ amountCents: -1 }],
    [{ amountCents: 1.5 }],
    [{ amountCents: 100, expirationSeconds: 300 }],
    [{ amountCents: 100, concept: "x".repeat(41) }],
    [{ amountCents: 100, numRef: "12345678" }],
    [{ amountCents: 100, numRef: "12a" }],
    [{ amountCents: 100, metadata: { ["k".repeat(41)]: "v" } }],
    [{ amountCents: 100, metadata: { k: "v".repeat(501) } }],
    [{ amountCents: 100, metadata: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, i])) }],
  ])("rejects invalid input %j without calling pey", async (input) => {
    const { client, fetchMock } = setup();
    await expect(client.createQr(input)).rejects.toThrow(PeyValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("sendPush", () => {
  it("posts phone, MXN amount and an explicit 3600 s expiration; parses 200", async () => {
    const { client, call } = setup(json(200, pushOk));
    const res = await client.sendPush({ amountCents: 1, phone10: "5500000000", concept: "Saldo" });
    expect(res).toEqual(pushOk);
    expect(call(0).url).toBe("https://api.pey.mx/codi/pn");
    expect(call(0).body).toEqual({ amount: 0.01, phoneNumber: "5500000000", expiration: 3600, concept: "Saldo" });
  });

  it.each([
    [{ amountCents: 0, phone10: "5500000000" }],
    [{ amountCents: 100_000_001, phone10: "5500000000" }],
    [{ amountCents: 100, phone10: "550000000" }],
    [{ amountCents: 100, phone10: "55-0000-0000" }],
    [{ amountCents: 100, phone10: "5500000000", expirationSeconds: 359 }],
  ])("rejects invalid input %j without calling pey", async (input) => {
    const { client, fetchMock } = setup();
    await expect(client.sendPush(input)).rejects.toThrow(PeyValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not retry when fetch itself fails (a retry could double-charge)", async () => {
    const { client, fetchMock } = setup(new TypeError("network down"));
    await expect(client.sendPush({ amountCents: 1, phone10: "5500000000" })).rejects.toThrow("network down");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("retries", () => {
  const limit = () => json(429, { error: { type: "CALL_LIMIT_REACHED", message: "limit", requestId: "req-1" } });
  const down = () => json(503, { error: { type: "SERVICE_UNAVAILABLE", message: "maintenance" } });

  it("retries a 429 and then succeeds", async () => {
    const { client, fetchMock, sleep } = setup(limit(), json(201, qrOk));
    await expect(client.createQr({ amountCents: 1 })).resolves.toMatchObject({ id: "AB12CD34EF" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("gives up after 2 retries on 429 (3 calls in total)", async () => {
    const { client, fetchMock } = setup(limit(), limit(), limit());
    const err = await client.getTransaction("tx-1").catch((e) => e);
    expect(err).toBeInstanceOf(PeyApiError);
    expect(err).toMatchObject({ status: 429, type: "CALL_LIMIT_REACHED", requestId: "req-1" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("gives up after 2 retries on 503 (3 calls in total)", async () => {
    const { client, fetchMock } = setup(down(), down(), down());
    await expect(client.sendPush({ amountCents: 1, phone10: "5500000000" })).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([400, 404, 500])("does not retry %i", async (status) => {
    const { client, fetchMock } = setup(json(status, { error: { type: "X", message: "nope" } }));
    await expect(client.getTransaction("tx-1")).rejects.toMatchObject({ status });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("handles a non-JSON error body", async () => {
    const { client } = setup(new Response("<html>bad gateway</html>", { status: 502 }));
    await expect(client.getTransaction("tx-1")).rejects.toMatchObject({ status: 502, type: undefined });
  });

  it("never puts the API key in error messages", async () => {
    const { client } = setup(json(400, { error: { type: "INVALID_REQUEST", message: "bad" } }));
    const err = await client.createQr({ amountCents: 1 }).catch((e: Error) => e);
    expect(String(err.message)).not.toContain(API_KEY);
  });
});

describe("response validation", () => {
  it("rejects a 2xx body with the wrong shape", async () => {
    const { client } = setup(json(201, { qrString: "x" }));
    await expect(client.createQr({ amountCents: 1 })).rejects.toThrow(PeyResponseError);
  });

  it("rejects a 2xx body that is not JSON", async () => {
    const { client } = setup(new Response("ok", { status: 200 }));
    await expect(client.getTransaction("tx-1")).rejects.toThrow(PeyResponseError);
  });
});

describe("getTransaction", () => {
  it("parses the transaction and adds amountCents", async () => {
    const { client, call } = setup(json(200, tx("01HXYZTXN1234567890ABCDE00")));
    const t = await client.getTransaction("01HXYZTXN1234567890ABCDE00");
    expect(call(0).url).toBe("https://api.pey.mx/transaction/01HXYZTXN1234567890ABCDE00");
    expect(call(0).method).toBe("GET");
    expect(t.amountCents).toBe(10250);
    expect(t.payableId).toBe("AB12CD34EF");
    expect(t.amountBreakdown?.fee).toBe(2.5);
  });
});

describe("listTransactions", () => {
  it("follows nextToken until null", async () => {
    const { client, call, fetchMock } = setup(
      json(200, { items: [tx("a"), tx("b")], nextToken: "tok/1" }),
      json(200, { items: [tx("c", 0.01)], nextToken: null }),
    );
    const items = await client.listTransactions();
    expect(items.map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(items[2].amountCents).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(call(0).url).toBe("https://api.pey.mx/transaction/api-key");
    expect(call(1).url).toBe("https://api.pey.mx/transaction/api-key?nextToken=tok%2F1");
  });

  it("stops at the page cap instead of looping", async () => {
    const { client, fetchMock } = setup(
      json(200, { items: [], nextToken: "t1" }),
      json(200, { items: [], nextToken: "t2" }),
    );
    await expect(client.listTransactions({ maxPages: 2 })).rejects.toThrow(PeyResponseError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops when pey repeats a nextToken", async () => {
    const { client, fetchMock } = setup(
      json(200, { items: [], nextToken: "same" }),
      json(200, { items: [], nextToken: "same" }),
    );
    await expect(client.listTransactions()).rejects.toThrow(/repeated/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("listQrTransactions", () => {
  it("pages through one QR's payments", async () => {
    const { client, call } = setup(
      json(200, { items: [tx("a", 0.01)], nextToken: "n1" }),
      json(200, { items: [tx("b", 0.01)] }),
    );
    const items = await client.listQrTransactions("AB12CD34EF");
    expect(items.map((t) => t.id)).toEqual(["a", "b"]);
    expect(call(0).url).toBe("https://api.pey.mx/transaction/codi/qr/AB12CD34EF");
    expect(call(1).url).toBe("https://api.pey.mx/transaction/codi/qr/AB12CD34EF?nextToken=n1");
  });

  it("requires a QR id", () => {
    const { client } = setup();
    expect(() => client.listQrTransactions("")).toThrow(PeyValidationError);
  });
});

describe("bankAccountId", () => {
  it("rejects a non-ULID default account (e.g. the portal's user UUID)", () => {
    expect(() =>
      createPeyClient({ apiKey: API_KEY, bankAccountId: "00000000-0000-4000-8000-000000000000" }),
    ).toThrow(PeyValidationError);
  });
});

describe("getAccount", () => {
  it("returns codiStatus", async () => {
    const { client, call } = setup(json(200, { id: "01JBAVWE4NS5TGXHWGMX3KH23Q", codiStatus: "PENDING", dateCreated: 1704067200 }));
    const a = await client.getAccount("01JBAVWE4NS5TGXHWGMX3KH23Q");
    expect(a.codiStatus).toBe("PENDING");
    expect(call(0).url).toBe("https://api.pey.mx/bank-account/01JBAVWE4NS5TGXHWGMX3KH23Q");
  });

  it("requires an id", async () => {
    const { client, fetchMock } = setup();
    await expect(client.getAccount()).rejects.toThrow(PeyValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
