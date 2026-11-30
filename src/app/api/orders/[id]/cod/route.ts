import { NextResponse } from "next/server";

/** Orders are read-only in the dashboard: confirming or cancelling an order from here is switched off. */
export async function POST() {
  return NextResponse.json({ error: "Orders are read-only here. They cannot be confirmed or cancelled from the dashboard." }, { status: 405 });
}
