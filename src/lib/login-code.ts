import { sendEmail } from "@/lib/mail";

/**
 * How a login code went out. Login codes go only by email now; older audit
 * entries also show "SMS" and "E-posta (SMS gönderilemedi)".
 */
export type LoginCodeChannel = "email";

export function phoneCodeSms(code: string): string {
  return `Dernek Üye Paneli telefon doğrulama kodunuz: ${code}. Kod 5 dakika geçerlidir.`;
}

/** Emails the login code; throws if the email can't be sent */
export async function deliverLoginCode(input: {
  user: { name: string; email: string };
  code: string;
}): Promise<LoginCodeChannel> {
  const { user, code } = input;
  await sendEmail({
    to: user.email,
    subject: "Dernek Üye Paneli Giriş Kodu",
    text: `Merhaba ${user.name}, giriş kodunuz: ${code}. Kod 5 dakika geçerlidir. Bu girişi siz yapmadıysanız şifrenizi değiştirin.`,
  });
  return "email";
}
