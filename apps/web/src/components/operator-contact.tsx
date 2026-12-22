import { OPERATOR_EMAIL } from "@/lib/operator";

export function OperatorContact() {
  return OPERATOR_EMAIL ? (
    <a href={`mailto:${OPERATOR_EMAIL}`}>{OPERATOR_EMAIL}</a>
  ) : (
    <>the person who gave you this address</>
  );
}
