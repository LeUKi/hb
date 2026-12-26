import { CopyButton } from "../ui/copy-button";

/**
 * The rows that find an order again, on a 转入's page, a 转出's and a
 * 转账's through 对方的收银台: this site's number, and Credit 站's once it
 * has given one. The rest of it is said above (07 §14).
 */
export function orderRows(order: {
  businessNo: string;
  externalOrderId: string | null;
}) {
  return [
    numberRow("本站业务号", order.businessNo),
    ...(order.externalOrderId
      ? [numberRow("Credit 订单号", order.externalOrderId)]
      : []),
  ];
}

const numberRow = (label: string, value: string) => ({
  label,
  value: <span className="font-mono text-sm">{value}</span>,
  action: <CopyButton value={value} label={label} />,
});
