import { afterEach, describe, expect, it, vi } from "vitest";
import { deliverLoginCode, phoneCodeSms } from "./login-code";
import { netgsmClient } from "./sms/netgsm";

const mail = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock("@/lib/mail", () => mail);
vi.mock("@/lib/sms/netgsm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sms/netgsm")>()),
  netgsmClient: vi.fn(),
}));

const user = { name: "Ayşe", email: "ayse@example.com" };

afterEach(() => {
  mail.sendEmail.mockReset();
  vi.mocked(netgsmClient).mockReset();
});

describe("deliverLoginCode", () => {
  it("sends the code by email, never by SMS", async () => {
    expect(await deliverLoginCode({ user, code: "123456" })).toBe("email");
    expect(netgsmClient).not.toHaveBeenCalled();
    expect(mail.sendEmail).toHaveBeenCalledTimes(1);
    const mailArg = mail.sendEmail.mock.calls[0][0];
    expect(mailArg.to).toBe(user.email);
    expect(mailArg.subject).toBe("Dernek Üye Paneli Giriş Kodu");
    expect(mailArg.text).toContain("123456");
  });

  it("throws when the email fails", async () => {
    mail.sendEmail.mockRejectedValue(new Error("smtp down"));
    await expect(deliverLoginCode({ user, code: "123456" })).rejects.toThrow(
      "smtp down",
    );
  });
});

describe("sms copy", () => {
  it("uses the exact texts", () => {
    expect(phoneCodeSms("123456")).toBe(
      "Dernek Üye Paneli telefon doğrulama kodunuz: 123456. Kod 5 dakika geçerlidir.",
    );
  });
});
