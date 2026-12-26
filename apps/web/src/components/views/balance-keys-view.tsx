import { useSessionUser } from "../../lib/session";
import { ApiKeysPage } from "../balance/api-keys";

/** 开放接口密钥 (/balance/keys): the keys one's own sites and programs use. */
export function BalanceKeysView() {
  const user = useSessionUser();
  if (!user) return null;
  return <ApiKeysPage key={user.id} user={user} />;
}
