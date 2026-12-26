import { browserEngines } from "./engines";
import { MusicPlayer, type MusicSnapshot } from "./store";

export const musicPlayer = new MusicPlayer(browserEngines);

export function reportable(before: MusicSnapshot, after: MusicSnapshot): boolean {
  return before.track?.id !== after.track?.id || before.playing !== after.playing || before.volume !== after.volume || before.error !== after.error;
}
