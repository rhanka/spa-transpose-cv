import { Alert, AppHeader, AppShell, Card, Container, ThemeProvider, Typography } from '@sentropic/design-system-preact';
import { sentTechTheme } from '@sentropic/design-system-themes';

/**
 * Lot 1 shell: the design-system frame only. Pages are ported in lot 3 and
 * the per-tenant theme arrives in lot 2; until then the Sent-Tech theme
 * applies. Composition only: no raw element styling, no CSS of our own.
 */
export function App() {
  return (
    <ThemeProvider theme={sentTechTheme}>
      {/* design-system-preact 0.1.0: the site variant renders `topChrome ?? children`,
          so the header goes in children with the page (reported to ds for 0.2.0). */}
      <AppShell variant="site">
        <AppHeader brandName="Sent-Tech" productName="Transpose CV" brandHref="/next/" />
        <main>
          <Container size="md" padding>
            <Card>
              <Typography as="h1" variant="h2">
                Nouvelle interface
              </Typography>
              <Typography as="p" tone="muted">
                Aperçu en construction de l'interface sur le design system. L'application en service reste
                disponible à l'adresse habituelle.
              </Typography>
              <Alert tone="info" title="Aperçu" message="Les pages arrivent une à une ; rien ici n'envoie de CV." />
            </Card>
          </Container>
        </main>
      </AppShell>
    </ThemeProvider>
  );
}
