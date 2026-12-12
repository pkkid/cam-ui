import { Search, X } from "lucide-react";
import { useRef } from "react";

import { Button } from "~/components/ui/button";
import { Section } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Navigation } from "./Navigation";
import { searchCategories, type Category, type Destination } from "./search";

export function Overview({ categories, query, setQuery, open }: {
  categories: Category[];
  query: string;
  setQuery: (query: string) => void;
  open: (id: Destination) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const results = searchCategories(categories, query);
  const first = results[0];
  const focusSearch = () => input.current?.focus();
  return (
    <Section title="Camera settings">
      <div className="relative">
        <Input ref={input} type="search" icon={<Search aria-hidden />} placeholder="Find a setting" aria-label="Find a setting"
          className="pe-8" value={query} onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.preventDefault();
              setQuery("");
            } else if (e.key === "Enter" && first) {
              e.preventDefault();
              open(first.id);
            } else if (e.key === "ArrowDown" && first) {
              e.preventDefault();
              e.currentTarget.closest("section")?.querySelector<HTMLElement>("[data-category]")?.focus();
            }
          }} />
        {query && (
          <Button variant="ghost-muted" size="icon-xs" aria-label="Clear search" className="absolute end-1 top-1"
            onClick={() => { setQuery(""); focusSearch(); }}>
            <X />
          </Button>
        )}
      </div>
      <Navigation results={results} open={open} focusSearch={focusSearch} />
    </Section>
  );
}
