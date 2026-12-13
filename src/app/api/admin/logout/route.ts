import { NextResponse } from "next/server";
import { clearAdminSession } from "@/lib/admin-auth";
import { isSameOrigin, jsonError } from "@/lib/api";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return jsonError("Cross-origin request rejected.", 403);
  await clearAdminSession();
  return NextResponse.json({ authenticated: false });
}
