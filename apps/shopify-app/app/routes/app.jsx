import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { authenticate } from "../shopify.server";
import { engraveEnabled } from "../engraveGate.server";
import { aiGenerationEnabled } from "../generations.server";

export const loader = async ({ request }) => {
  // Every installed shop gets the admin. A shop with no subscription runs on
  // the Preview tier (billing.server getAdminPlan) rather than being sent to
  // Shopify's pricing page; the Workspace loader reports `paid`/`pricingUrl`.
  const { session } = await authenticate.admin(request);

  // eslint-disable-next-line no-undef
  return { apiKey: process.env.SHOPIFY_API_KEY || "", engrave: engraveEnabled(session?.shop), bulk: aiGenerationEnabled(session?.shop) };
};

export default function App() {
  const { apiKey, engrave, bulk } = useLoaderData();

  // NOTE for the "Choose a plan" control (Workspace, unpaid shops): the pricing
  // page is an admin URL that cannot be embedded in this app's iframe, so it
  // must open top-level. Keep a plain <a href={pricingUrl} target="_top"> as the
  // fallback beside the s-button. App Bridge only intercepts navigation from
  // Polaris s-* components, so a user click on target="_top" is the one
  // top-level break-out that still works if App Bridge misbehaves -- and it is
  // the recovery path an unpaid merchant has. Deliberately not
  // TopLevelAdminAction (an <s-button>) for that fallback.
  return (
    <AppProvider embedded apiKey={apiKey}>
      <s-app-nav>
        {/* rel="home" makes this the landing page and, per App Bridge, keeps it
            out of the menu list: the app's name in the sidebar already goes here. */}
        <s-link href="/app" rel="home">Workspace</s-link>
        <s-link href="/app/models">Models</s-link>
        {/* Only where "Create with AI" is on (AI_GENERATION_SHOPS). */}
        {bulk && <s-link href="/app/bulk">Create in bulk</s-link>}
        <s-link href="/app/analytics">Analytics</s-link>
        {/* Custom engraving shops only (ENGRAVE_SHOPS). */}
        {engrave && <s-link href="/app/designs">Custom designs</s-link>}
        <s-link href="/app/tutorial">Tutorial</s-link>
        <s-link href="/app/additional">Help</s-link>
      </s-app-nav>
      <Outlet />
    </AppProvider>
  );
}

// Shopify needs React Router to catch some thrown responses, so that their headers are included in the response.
export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
