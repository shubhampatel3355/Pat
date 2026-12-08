import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// Microsoft is mocked through fetch: these check what the app asks Graph to do, and what it does when Graph says no.
const BASE_ENV = {
  APP_URL: "https://os.example.com",
  DATABASE_URL: "postgresql://u:p@localhost:5432/x",
  AUTH_SECRET: "unit-test-secret-0123456789abcdef0123456789",
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  STORAGE_DRIVER: "local",
  MAIL_DRIVER: "graph",
  MAIL_FROM: "Pat Michaels OS <no-reply@patmichaels.com>",
  MS_GRAPH_TENANT_ID: "tenant-1",
  MS_GRAPH_CLIENT_ID: "client-1",
  MS_GRAPH_CLIENT_SECRET: "not-a-real-secret",
  MAIL_SEND_AS_DOMAINS: "patmichaels.com, PatMichaels.in",
};

beforeAll(() => {
  Object.assign(process.env, BASE_ENV);
});

type Call = { url: string; init: RequestInit };

/** Answers the token endpoint with a token, and sendMail per `send` (status by mailbox). */
function mockMicrosoft(send: (from: string) => number = () => 202) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.startsWith("https://login.microsoftonline.com/")) {
        return new Response(JSON.stringify({ access_token: "tok-1", expires_in: 3599 }), { status: 200 });
      }
      const from = decodeURIComponent(/\/users\/([^/]+)\/sendMail$/.exec(url)![1]!);
      const status = send(from);
      if (status === 202) return new Response(null, { status });
      return new Response(JSON.stringify({ error: { code: status === 404 ? "ErrorInvalidUser" : "ServiceUnavailable", message: "nope" } }), { status });
    }),
  );
  return {
    calls,
    sends: () => calls.filter((c) => c.url.includes("/sendMail")).map((c) => ({ url: c.url, body: JSON.parse(String(c.init.body)) })),
    tokenRequests: () => calls.filter((c) => c.url.startsWith("https://login.microsoftonline.com/")).length,
  };
}

const message = {
  to: "finance@patmichaels.com",
  subject: "Invoice PM/26-27/0001 raised — Acme",
  html: "<p>hi</p>",
  text: "hi",
  attachments: [{ filename: "PM-26-27-0001.pdf", content: Buffer.from("%PDF-1.7 test"), contentType: "application/pdf" }],
};

afterEach(async () => {
  vi.unstubAllGlobals();
  (await import("@/server/email/graph")).resetGraphToken();
});

describe("who an email may come from", () => {
  it("is a company mailbox when its domain is listed (any case), never an outside address", async () => {
    const { canSendAs } = await import("@/server/email/graph");
    expect(canSendAs("asha@patmichaels.com")).toBe(true);
    expect(canSendAs("Asha@PATMICHAELS.COM")).toBe(true);
    expect(canSendAs("ravi@patmichaels.in")).toBe(true);
    expect(canSendAs("shubham@gmail.com")).toBe(false);
    expect(canSendAs("asha@patmichaels.com.evil.io")).toBe(false);
  });

  it("reads the system sender out of MAIL_FROM", async () => {
    const { systemSender } = await import("@/server/email/mailer");
    expect(systemSender("Pat Michaels OS <no-reply@patmichaels.com>")).toEqual({ name: "Pat Michaels OS", address: "no-reply@patmichaels.com" });
    expect(systemSender('"Pat Michaels" <os@patmichaels.com>')).toEqual({ name: "Pat Michaels", address: "os@patmichaels.com" });
    expect(systemSender("os@patmichaels.com")).toEqual({ name: "", address: "os@patmichaels.com" });
  });
});

describe("sending as the employee through Microsoft Graph", () => {
  it("sends from their own mailbox, saves it to their Sent Items and attaches the PDF", async () => {
    const ms = mockMicrosoft();
    const { sendMail } = await import("@/server/email/mailer");
    const result = await sendMail({ ...message, sendAs: { address: "asha@patmichaels.com", name: "Asha Rao" } });

    expect(result).toEqual({ from: "asha@patmichaels.com" });
    const [send] = ms.sends();
    expect(send!.url).toBe("https://graph.microsoft.com/v1.0/users/asha%40patmichaels.com/sendMail");
    expect(send!.body.saveToSentItems).toBe(true);
    expect(send!.body.message.toRecipients).toEqual([{ emailAddress: { address: "finance@patmichaels.com" } }]);
    expect(send!.body.message.replyTo).toBeUndefined();
    expect(send!.body.message.attachments).toEqual([
      { "@odata.type": "#microsoft.graph.fileAttachment", name: "PM-26-27-0001.pdf", contentType: "application/pdf", contentBytes: Buffer.from("%PDF-1.7 test").toString("base64") },
    ]);
    const tokenCall = ms.calls[0]!;
    expect(tokenCall.url).toBe("https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token");
    expect(String(tokenCall.init.body)).toContain("grant_type=client_credentials");
    expect((tokenCall.init.headers as Record<string, string>)["content-type"]).toBe("application/x-www-form-urlencoded");
  });

  it("signs in once and reuses the token for later emails", async () => {
    const ms = mockMicrosoft();
    const { sendMail } = await import("@/server/email/mailer");
    await sendMail({ ...message, sendAs: { address: "asha@patmichaels.com", name: "Asha Rao" } });
    await sendMail({ ...message, sendAs: { address: "ravi@patmichaels.com", name: "Ravi K" } });
    expect(ms.tokenRequests()).toBe(1);
    expect(ms.sends().map((s) => s.url)).toEqual([
      "https://graph.microsoft.com/v1.0/users/asha%40patmichaels.com/sendMail",
      "https://graph.microsoft.com/v1.0/users/ravi%40patmichaels.com/sendMail",
    ]);
  });

  it("falls back to the system mailbox, replies to the employee, when Microsoft refuses their mailbox", async () => {
    const ms = mockMicrosoft((from) => (from === "asha@patmichaels.com" ? 404 : 202));
    const { sendMail } = await import("@/server/email/mailer");
    const result = await sendMail({ ...message, sendAs: { address: "asha@patmichaels.com", name: "Asha Rao" } });

    expect(result).toEqual({ from: "no-reply@patmichaels.com" });
    const sends = ms.sends();
    expect(sends.map((s) => s.url)).toEqual([
      "https://graph.microsoft.com/v1.0/users/asha%40patmichaels.com/sendMail",
      "https://graph.microsoft.com/v1.0/users/no-reply%40patmichaels.com/sendMail",
    ]);
    expect(sends[1]!.body.message.replyTo).toEqual([{ emailAddress: { address: "asha@patmichaels.com" } }]);
    expect(sends[1]!.body.message.attachments).toHaveLength(1);
  });

  it("leaves it to the queue to retry when Microsoft is down, rather than sending from someone else", async () => {
    const ms = mockMicrosoft(() => 503);
    const { sendMail } = await import("@/server/email/mailer");
    const { GraphMailError } = await import("@/server/email/graph");
    const err = await sendMail({ ...message, sendAs: { address: "asha@patmichaels.com", name: "Asha Rao" } }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(GraphMailError);
    expect((err as InstanceType<typeof GraphMailError>).transient).toBe(true);
    expect(ms.sends()).toHaveLength(1);
  });

  it("sends an outside address's mail from the system mailbox without trying theirs", async () => {
    const ms = mockMicrosoft();
    const { sendMail } = await import("@/server/email/mailer");
    const result = await sendMail({ ...message, sendAs: { address: "shubham@gmail.com", name: "Shubham Patel" } });

    expect(result).toEqual({ from: "no-reply@patmichaels.com" });
    const sends = ms.sends();
    expect(sends.map((s) => s.url)).toEqual(["https://graph.microsoft.com/v1.0/users/no-reply%40patmichaels.com/sendMail"]);
    expect(sends[0]!.body.message.replyTo).toEqual([{ emailAddress: { address: "shubham@gmail.com" } }]);
  });
});

describe("Microsoft 365 settings", () => {
  async function parse(overrides: Record<string, string>) {
    const saved = { ...process.env };
    Object.assign(process.env, overrides);
    vi.resetModules();
    try {
      return (await import("@/server/env")).env();
    } finally {
      process.env = saved;
    }
  }

  it("need all three MS_GRAPH_* values, or none", async () => {
    await expect(parse({ MAIL_DRIVER: "file", MS_GRAPH_CLIENT_SECRET: "" })).rejects.toThrow(/MS_GRAPH_CLIENT_SECRET: Set all three/);
    await expect(parse({ MAIL_DRIVER: "graph", MS_GRAPH_TENANT_ID: "", MS_GRAPH_CLIENT_ID: "", MS_GRAPH_CLIENT_SECRET: "" })).rejects.toThrow(/MS_GRAPH_TENANT_ID is required when MAIL_DRIVER=graph/);
    await expect(parse({ MAIL_DRIVER: "file", MS_GRAPH_TENANT_ID: "", MS_GRAPH_CLIENT_ID: "", MS_GRAPH_CLIENT_SECRET: "" })).resolves.toBeTruthy();
  });

  it("reject a FINANCE_EMAIL that isn't an address, and treat empty as off", async () => {
    await expect(parse({ FINANCE_EMAIL: "finance team" })).rejects.toThrow(/FINANCE_EMAIL must be an email address/);
    expect((await parse({ FINANCE_EMAIL: "" })).FINANCE_EMAIL).toBeUndefined();
    expect((await parse({ FINANCE_EMAIL: " finance@patmichaels.com " })).FINANCE_EMAIL).toBe("finance@patmichaels.com");
  });
});
