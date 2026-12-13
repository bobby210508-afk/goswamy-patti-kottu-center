import "server-only";

type WhatsAppMessageOptions = {
  phone: string;
  templateName: string;
  fallbackText: string;
  variables: string[];
};

function isPlaceholder(value: string | undefined): boolean {
  if (!value) return true;
  const normalized = value.trim().toLowerCase();
  return (
    normalized.includes("placeholder") ||
    normalized.includes("your-") ||
    normalized.includes("your_") ||
    normalized.includes("1234567890") ||
    normalized.includes("test_") ||
    normalized === "test" ||
    normalized.includes("change-me")
  );
}

function normalizeWhatsAppPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits.length === 10 ? `91${digits}` : digits;
}

export async function sendWhatsAppMessage({
  phone,
  templateName,
  fallbackText,
  variables
}: WhatsAppMessageOptions): Promise<boolean> {
  const token = process.env.WHATSAPP_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const recipient = normalizeWhatsAppPhone(phone);

  if (
    isPlaceholder(token) ||
    isPlaceholder(phoneNumberId) ||
    !recipient ||
    isPlaceholder(templateName)
  ) {
    console.info("WhatsApp fallback (Cloud API not configured):", fallbackText);
    return false;
  }

  try {
    const response = await fetch(
      `https://graph.facebook.com/v20.0/${phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: recipient,
          type: "template",
          template: {
            name: templateName,
            language: { code: process.env.WHATSAPP_TEMPLATE_LANGUAGE || "en" },
            components: [
              {
                type: "body",
                parameters: variables.map((text) => ({ type: "text", text }))
              }
            ]
          }
        }),
        cache: "no-store"
      }
    );

    if (!response.ok) {
      console.error(
        `WhatsApp template failed (${response.status}); fallback: ${fallbackText}`,
        await response.text()
      );
      return false;
    }

    return true;
  } catch (error) {
    console.error("WhatsApp Cloud API request failed; fallback:", fallbackText, error);
    return false;
  }
}

export async function sendWhatsAppTemplate({
  to,
  template,
  parameters
}: {
  to: string;
  template: string;
  parameters: string[];
}): Promise<void> {
  await sendWhatsAppMessage({
    phone: to,
    templateName: template,
    fallbackText: `Clinic update for ${to}`,
    variables: parameters
  });
}

export function getWhatsAppTemplate(name: string, fallback: string): string {
  return process.env[name] || fallback;
}
