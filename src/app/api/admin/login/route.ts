import { NextResponse } from "next/server";
import { z } from "zod";
import { isSameOrigin, jsonError } from "@/lib/api";
import { setAdminSession, verifyAdminPin } from "@/lib/admin-auth";

const schema = z.object({ pin: z.string().min(1).max(128) });

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return jsonError("Cross-origin request rejected.", 403);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) return jsonError("Enter the receptionist PIN.", 400);
  if (!verifyAdminPin(parsed.data.pin)) return jsonError("Incorrect PIN.", 401);

  await setAdminSession();
  return NextResponse.json({ authenticated: true });
}
