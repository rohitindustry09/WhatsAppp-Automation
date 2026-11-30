import { redirect } from "next/navigation";

/** WhatsApp first: the app opens on the chats. The old overview now lives at /overview. */
export default function HomePage() {
  redirect("/inbox");
}
