import { Section } from "~/components/ui/card";
import { AddTheme, ThemeCards } from "~/features/themes/ThemePicker";
import { themeFor, useThemeSettings } from "~/lib/themes";
import { appearanceSummary } from "./logic";

export function AppearanceSection({ id }: { id?: string }) {
  const settings = useThemeSettings();
  return (
    <Section
      id={id}
      title="Appearance"
      description={appearanceSummary(settings.mode, themeFor(settings, "light").label, themeFor(settings, "dark").label)}
      className="gap-[15px]"
      tools={<AddTheme />}
    >
      <ThemeCards />
    </Section>
  );
}
