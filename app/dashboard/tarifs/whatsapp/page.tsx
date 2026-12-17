import { SeyaV2Offers } from "@/components/tarifs/seya-v2-offers";
import { WhatsappPacks } from "@/components/tarifs/pack-subscribe";

export default function TarifWhatsappPage() {
  return (
    <section className="space-y-8">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-semibold">Seya Essential</h2>
        <p className="mt-2 max-w-3xl text-sm font-medium leading-6 text-slate-600">
          Accueil WhatsApp, qualification, prise de rendez-vous et relances
          classiques. Le montant affiché suit le volume de leads et la formule.
          Les suppléments Performance et Business, ainsi que les options, restent inchangés.
        </p>
      </div>

      <WhatsappPacks />

      <SeyaV2Offers />
    </section>
  );
}
