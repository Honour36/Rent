import { notFound } from "next/navigation";
import { YearRecords } from "./year-records";

export default async function YearPage({ params }: { params: Promise<{ year: string }> }) {
  const { year } = await params;
  if (!/^(20\d{2}|2100)$/.test(year)) notFound();
  return <YearRecords key={year} year={Number(year)} />;
}
