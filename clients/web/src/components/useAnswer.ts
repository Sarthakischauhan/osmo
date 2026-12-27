/** Sends an answer to one wait. The wait closes when the stream says so, not when the request returns. */
import { useCallback, useState } from "react";
import { type InputReply, answerInput } from "@/lib/inputs";

export function useAnswer(requestId: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = useCallback(
    async (reply: InputReply): Promise<boolean> => {
      setBusy(true);
      setError("");
      try {
        await answerInput(requestId, reply);
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not send it.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [requestId],
  );
  return { busy, error, send };
}
