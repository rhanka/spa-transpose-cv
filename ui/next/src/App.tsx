import { Alert, AppHeader, AppShell, Container, Hero, Stack, ThemeProvider } from '@sentropic/design-system-preact';
import { sentTechTheme } from '@sentropic/design-system-themes';

/**
 * Lot 1 shell: the design-system frame only. Pages are ported in lot 3 and
 * the per-tenant theme arrives in lot 2; until then the Sent-Tech theme
 * applies. Composition only: no raw element styling, no CSS of our own.
 */
export function App() {
  return (
    <ThemeProvider theme={sentTechTheme}>
      <AppShell
        variant="site"
        topChrome={<AppHeader brandName="Sent-Tech" productName="Transpose CV" brandHref="/next/" />}
        main={
          <Stack as="main" gap={6}>
            <Hero
              size="compact"
              align="start"
              title="Nouvelle interface"
              subtitle="Aperçu en construction de l'interface sur le design system. L'application en service reste disponible à l'adresse habituelle."
            />
            <Container size="md" padding>
              <Alert tone="info" title="Aperçu" message="Les pages arrivent une à une ; rien ici n'envoie de CV." />
            </Container>
          </Stack>
        }
      />
    </ThemeProvider>
  );
}
