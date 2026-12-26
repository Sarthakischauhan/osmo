import { toast } from "sonner";

export async function answerLoginOffer(offerId: string, save: boolean, fetcher: typeof fetch = fetch): Promise<void> {
  try {
    const response = await fetcher(`/api/logins/offers/${encodeURIComponent(offerId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ save }),
    });
    if (response.status === 410) {
      toast.error("That offer expired. Sign in again to save the login.");
      return;
    }
    if (!response.ok) {
      toast.error(`Could not save the login (${response.status}).`);
      return;
    }
    if (save) toast.success("Saved to your keychain. Osmo fills it only on that site, after you approve.");
  } catch {
    toast.error("Could not reach Osmo to save the login.");
  }
}
