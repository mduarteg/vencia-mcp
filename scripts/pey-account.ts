/**
 * Prints the CoDi status of the receiving bank account (GET /bank-account/{id}).
 * Run daily until it says ACTIVE: `pnpm pey:account [bankAccountId]` (defaults to PEY_BANK_ACCOUNT_ID).
 * Prints only status fields: the response also carries the holder's name, CLABE and RFC.
 */
import { isUlid, PeyApiError, peyFromEnv } from "../src/lib/pey/client";

async function main(): Promise<number> {
  const id = process.argv[2] || process.env.PEY_BANK_ACCOUNT_ID;
  if (!process.env.PEY_API_KEY) {
    console.error("PEY_API_KEY is not set (.env).");
    return 2;
  }
  if (!id) {
    console.error(
      "PEY_BANK_ACCOUNT_ID is not set (.env). It is the ULID returned by POST /bank-account " +
        "when the CLABE was registered; pey has no endpoint to list accounts.",
    );
    return 2;
  }
  if (!isUlid(id)) {
    console.error(
      `PEY_BANK_ACCOUNT_ID is not a pey bank account id: expected a 26-char ULID, got ${id.length} chars. ` +
        "The portal's 'ID de Usuario' is a profile id, not a bank account.",
    );
    return 2;
  }
  try {
    const account = await peyFromEnv({ bankAccountId: undefined }).getAccount(id);
    console.log(`codiStatus: ${account.codiStatus}`);
    if (account.errorMessage) console.log(`errorMessage: ${account.errorMessage}`);
    if (account.dateCreated) console.log(`registered: ${new Date(account.dateCreated * 1000).toISOString()}`);
    return account.codiStatus === "ACTIVE" ? 0 : 1;
  } catch (err) {
    if (err instanceof PeyApiError && err.status === 404) {
      console.error(
        "pey: bank account not found for this API key (404). GET /bank-account only sees accounts " +
          "registered through POST /bank-account with this key; a CLABE added in the portal (Finanzas) is not listed.",
      );
    } else {
      console.error(err instanceof Error ? err.message : String(err));
    }
    return 2;
  }
}

main().then((code) => process.exit(code));
