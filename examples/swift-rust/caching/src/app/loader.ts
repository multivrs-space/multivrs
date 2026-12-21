import { getRates } from "@/lib/rates";

export default async function loader() {
  return { rates: await getRates(), renderedAt: new Date().toISOString() };
}
