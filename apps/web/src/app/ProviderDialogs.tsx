import { useState } from "react";
import { AgentModelDialog } from "@/components/AgentModelDialog";
import type { useDesktopSupport } from "@/desktop/desktopSupport";
import { ConnectProviderDialog, type ProviderInfo } from "@/providers/ConnectProvider";

export function useProviderDialogs() {
  const [connecting, setConnecting] = useState<ProviderInfo>();
  const [agentModelOpen, setAgentModelOpen] = useState(false);
  const [returnToAgentSettings, setReturnToAgentSettings] = useState(false);
  return { connecting, setConnecting, agentModelOpen, setAgentModelOpen, returnToAgentSettings, setReturnToAgentSettings };
}

type ProviderDialogsProps = {
  dialogs: ReturnType<typeof useProviderDialogs>;
  providers: ProviderInfo[];
  refresh: () => void;
  desktop: ReturnType<typeof useDesktopSupport>;
};

export function ProviderDialogs({ dialogs, providers, refresh, desktop }: ProviderDialogsProps) {
  const { connecting, setConnecting, agentModelOpen, setAgentModelOpen, returnToAgentSettings, setReturnToAgentSettings } = dialogs;
  const closeConnect = () => {
    setConnecting(undefined);
    if (returnToAgentSettings) setAgentModelOpen(true);
    setReturnToAgentSettings(false);
  };
  return (
    <>
      <ConnectProviderDialog
        provider={connecting}
        onOpenChange={(open) => {
          if (!open) closeConnect();
        }}
        onConnected={() => {
          closeConnect();
          refresh();
        }}
      />
      <AgentModelDialog
        open={agentModelOpen}
        onOpenChange={setAgentModelOpen}
        providers={providers}
        onCredentialsChanged={refresh}
        onConnectKey={(provider) => {
          setReturnToAgentSettings(true);
          setAgentModelOpen(false);
          setConnecting(provider);
        }}
        desktop={desktop}
      />
    </>
  );
}
