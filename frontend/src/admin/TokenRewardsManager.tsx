import { useCallback, useState } from "react";
import { Text, View } from "reshaped";
import { RedemptionQueue } from "./RedemptionQueue";
import { RewardCatalogManager } from "./RewardCatalogManager";
import { TokenAdjustmentForm } from "./TokenAdjustmentForm";
import { TokenLedgerBrowser } from "./TokenLedgerBrowser";

type Props = {
  onSessionExpired: () => void;
};

export function TokenRewardsManager({ onSessionExpired }: Props) {
  const [refreshKey, setRefreshKey] = useState(0);
  const handleChanged = useCallback(() => {
    setRefreshKey((value) => value + 1);
  }, []);

  return (
    <div className="admin-token-workspace">
      <header className="admin-token-head">
        <Text as="h2" variant="headline-2">
          Household token economy
        </Text>
        <Text color="neutral-faded">
          Review active balances and the immutable ledger, manage the reward
          catalog, resolve child reward requests, and record reasoned manual
          adjustments. Tokens are family points for rewards, not money or
          account value.
        </Text>
      </header>
      <View gap={5} className="admin-token-sections">
        <TokenLedgerBrowser
          refreshKey={refreshKey}
          onSessionExpired={onSessionExpired}
        />
        <RewardCatalogManager
          refreshKey={refreshKey}
          onChanged={handleChanged}
          onSessionExpired={onSessionExpired}
        />
        <RedemptionQueue
          refreshKey={refreshKey}
          onChanged={handleChanged}
          onSessionExpired={onSessionExpired}
        />
        <TokenAdjustmentForm
          refreshKey={refreshKey}
          onChanged={handleChanged}
          onSessionExpired={onSessionExpired}
        />
      </View>
    </div>
  );
}
