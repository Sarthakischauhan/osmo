const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

export const metadata = {
  title: "Run a voice research assistant locally with Osmo",
  description: "Set up Osmo, connect a voice provider and try a research task while continuing the conversation.",
  alternates: { canonical: 'https://osmo.sarchauhan.dev/voice-research/' },
  openGraph: { title: "Run a voice research assistant locally with Osmo", description: "Set up Osmo, connect a voice provider and try a research task while continuing the conversation.", url: 'https://osmo.sarchauhan.dev/voice-research/', siteName: 'Osmo' },
  twitter: { card: 'summary', title: "Run a voice research assistant locally with Osmo", description: "Set up Osmo, connect a voice provider and try a research task while continuing the conversation." },
};

export default function Guide() {
  return (
    <main className="wrap guide">
      <a href={`${basePath}/`}>← Osmo</a>
      <h1>Keep talking while Osmo researches a question</h1>
      <p>Try planning a technical decision out loud. Hand off a comparison, add a constraint while you wait and check what the agent found.</p>
      <h2>Explore the sample first</h2>
      <p><a href={`${basePath}/`}>Open the sample workspace</a> to explore the interface. For a live microphone conversation you need your own running server and provider access.</p>
      <h2>Run the voice assistant</h2>
      <p>Follow the <a href="https://github.com/Sarthakischauhan/osmo/blob/main/docs/getting-started.md">local install guide</a>. With Bun and uv installed, run <code>make install</code> from the checkout. Start <code>make dev-server</code> and <code>make dev-web</code> in separate terminals.</p>
      <p>Open <code>http://localhost:5173</code> and connect xAI in Providers for the default voice experience. Check the <a href="https://github.com/Sarthakischauhan/osmo/blob/main/docs/configuration.md">agent and tool settings</a> before asking for web research. Running the app locally still sends requests to connected providers and may incur charges.</p>
      <h2>Try two turns</h2>
      <p>Start a voice session with the orb. Say “Research WebRTC versus WebSockets for a browser voice app in the background. Bring back two sources and one tradeoff for each option.”</p>
      <p>While the task runs, ask “What should I measure to tell whether a pause feels too long?” Check Tasks for progress and review any requested permissions.</p>
      <h2>Check the result</h2>
      <p>Read the transcript, open the sources and compare the findings with your latency requirements. If no research task appears, check the background provider and available tools before retrying.</p>
      <p><a href="https://github.com/Sarthakischauhan/osmo/blob/main/docs/getting-started.md">Set up Osmo →</a></p>
    </main>
  );
}
