import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it } from "vitest";
import { __resetDemoState, __demoAPI, demoState } from "@/api";
import { AdminView } from "@/components/AdminView";

const org = { id: "demo-org", name: "Demo", slug: "demo", role: "admin" };
const FEED = "https://purl.sportlink.nl/ical/team?token=abcdef1234567890";

function renderAdmin({ isAdmin = true } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter><QueryClientProvider client={qc}>
      <AdminView isAdmin={isAdmin} players={demoState.players} activeMatch={null} currentOrg={org} onShowGuide={() => {}} />
    </QueryClientProvider></MemoryRouter>,
  );
}

const follow = () => __demoAPI.addIcalFeed("demo-org", { url: FEED, teamId: null, pepiteCount: 3, locale: "fr" });

beforeEach(() => {
  __resetDemoState();
});

describe("Calendrier de la fédération (Admin → Programmer)", () => {
  it("follows the team's calendar: every match is scheduled", async () => {
    renderAdmin();
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Programmer" }));
    await user.click(screen.getByRole("button", { name: /Importer le calendrier de la fédération/ }));
    await user.click(screen.getByRole("button", { name: "Importer les matchs" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Colle le lien du calendrier.");

    await user.type(screen.getByLabelText("Lien du calendrier (iCal)"), FEED);
    await user.click(screen.getByRole("button", { name: "Importer les matchs" }));

    expect(await screen.findByText("3 matchs programmés depuis le calendrier")).toBeInTheDocument();
    expect(demoState.schedules).toHaveLength(3);
    expect(demoState.schedules.every(s => s.feed_id != null && s.starts_at)).toBe(true);
    expect(await screen.findByText(/🔗 Journée 1/)).toBeInTheDocument();
  });

  it("explains a link that is not a calendar", async () => {
    renderAdmin();
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Programmer" }));
    await user.click(screen.getByRole("button", { name: /Importer le calendrier de la fédération/ }));
    await user.type(screen.getByLabelText("Lien du calendrier (iCal)"), "pas un lien");
    await user.click(screen.getByRole("button", { name: "Importer les matchs" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Ce lien n'est pas un lien de calendrier");
    expect(demoState.icalFeeds).toHaveLength(0);
  });

  it("a calendar match is skipped, never deleted (the next read would bring it back)", async () => {
    await follow();
    renderAdmin();
    const user = userEvent.setup();
    const list = (await screen.findByText("Prochain match")).parentElement;
    expect(within(list).queryByRole("button", { name: "Annuler" })).toBeNull();
    await user.click(within(list).getByRole("button", { name: "Pas ce jour-là" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Pas de match ce jour-là" }));

    expect(await screen.findByText("Match sauté")).toBeInTheDocument();
    expect(demoState.schedules).toHaveLength(3);
    expect(demoState.schedules[0].last_opened_on).not.toBeNull();
    expect(await screen.findByText(/🔗 Journée 2/)).toBeInTheDocument();
  });

  it("stops following a calendar: its matches to come are removed", async () => {
    await follow();
    renderAdmin();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Autre match/ }));
    await user.click(screen.getByRole("tab", { name: "Programmer" }));
    expect(await screen.findByText("Championnat")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Relire maintenant" }));
    expect(await screen.findByText("Calendrier à jour : rien n’a changé")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Ne plus suivre" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Ne plus suivre" }));
    expect(await screen.findByText("Calendrier retiré")).toBeInTheDocument();
    expect(demoState.schedules).toHaveLength(0);
  });

  it("explains the Sportlink help page link: copy the Apple Calendar button", async () => {
    renderAdmin();
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Programmer" }));
    await user.click(screen.getByRole("button", { name: /Importer le calendrier de la fédération/ }));
    await user.type(screen.getByLabelText("Lien du calendrier (iCal)"), "https://purl.sportlink.nl/agenda/");
    await user.click(screen.getByRole("button", { name: "Importer les matchs" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Ajouter au Apple Calendar");
    expect(demoState.icalFeeds).toHaveLength(0);
  });

  it("shows a match gone from the calendar, kept until removed by hand", async () => {
    await follow();
    demoState.schedules[0].missing_since = new Date().toISOString();
    renderAdmin();
    const user = userEvent.setup();
    const list = (await screen.findByText("Prochain match")).parentElement;
    expect(await within(list).findByText(/N’est plus dans le calendrier de la fédération/)).toBeInTheDocument();

    await user.click(within(list).getByRole("button", { name: "Retirer ce match" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Retirer ce match" }));
    expect(await screen.findByText("Match retiré")).toBeInTheDocument();
    expect(demoState.schedules.map(s => s.label)).toEqual(["Journée 2", "Journée 3"]);
  });

  it("is for admins only (the link holds a private token)", async () => {
    renderAdmin({ isAdmin: false });
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Programmer" }));
    expect(screen.queryByRole("button", { name: /Importer le calendrier/ })).toBeNull();
  });
});
