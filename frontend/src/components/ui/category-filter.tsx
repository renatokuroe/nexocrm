"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search, Tag, X } from "lucide-react";
import { cn } from "@/lib/utils";

// Same value the backend uses for "client without category" (pipeline.repository.ts NO_CATEGORY)
export const NO_CATEGORY = "__none__";

export interface CategoryOption {
    category: string | null; // null = without category
    total: number;
}

interface CategoryFilterProps {
    value: string; // "" = all categories
    options: CategoryOption[];
    onChange: (value: string) => void;
}

function normalize(text: string) {
    return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

// Searchable single-choice filter: there are hundreds of categories, so a plain select is unusable.
export function CategoryFilter({ value, options, onChange }: CategoryFilterProps) {
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState("");
    const containerRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!open) return;
        searchRef.current?.focus();
        const onPointerDown = (event: PointerEvent) => {
            if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") setOpen(false);
        };
        document.addEventListener("pointerdown", onPointerDown);
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("pointerdown", onPointerDown);
            document.removeEventListener("keydown", onKeyDown);
        };
    }, [open]);

    const total = options.reduce((sum, option) => sum + option.total, 0);
    const filtered = useMemo(() => {
        const term = normalize(search.trim());
        return options.filter((option) => !term || normalize(option.category ?? "sem categoria").includes(term));
    }, [options, search]);

    const label = !value ? "Todas as categorias" : value === NO_CATEGORY ? "Sem categoria" : value;

    const choose = (next: string) => {
        onChange(next);
        setOpen(false);
        setSearch("");
    };

    return (
        <div ref={containerRef} className="relative">
            <div className="flex items-center">
                <button
                    type="button"
                    className={cn(
                        "inline-flex h-10 max-w-[280px] items-center gap-2 rounded-xl border bg-white px-3 text-sm font-semibold transition hover:bg-slate-50",
                        value ? "border-sky-300 text-sky-700" : "border-slate-200 text-slate-600"
                    )}
                    onClick={() => setOpen((prev) => !prev)}
                    aria-haspopup="listbox"
                    aria-expanded={open}
                >
                    <Tag className="h-4 w-4 shrink-0" />
                    <span className="truncate">{label}</span>
                    <ChevronDown className="h-4 w-4 shrink-0" />
                </button>
                {value ? (
                    <button
                        type="button"
                        className="ml-1 inline-flex rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
                        onClick={() => choose("")}
                        aria-label="Limpar filtro de categoria"
                        title="Limpar filtro"
                    >
                        <X className="h-4 w-4" />
                    </button>
                ) : null}
            </div>

            {open ? (
                <div className="absolute left-0 top-12 z-30 w-[320px] rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
                    <div className="mb-2 flex items-center gap-2 rounded-lg border border-slate-200 px-2">
                        <Search className="h-4 w-4 text-slate-400" />
                        <input
                            ref={searchRef}
                            className="h-9 w-full bg-transparent text-sm outline-none"
                            placeholder="Buscar categoria..."
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                        />
                    </div>
                    <div className="max-h-[320px] overflow-auto" role="listbox">
                        {!search ? (
                            <OptionRow label="Todas as categorias" total={total} selected={!value} onClick={() => choose("")} />
                        ) : null}
                        {filtered.map((option) => {
                            const optionValue = option.category ?? NO_CATEGORY;
                            return (
                                <OptionRow
                                    key={optionValue}
                                    label={option.category ?? "Sem categoria"}
                                    muted={!option.category}
                                    total={option.total}
                                    selected={value === optionValue}
                                    onClick={() => choose(optionValue)}
                                />
                            );
                        })}
                        {filtered.length === 0 ? <p className="px-2 py-3 text-sm text-slate-500">Nenhuma categoria encontrada.</p> : null}
                    </div>
                </div>
            ) : null}
        </div>
    );
}

function OptionRow({ label, total, selected, muted, onClick }: { label: string; total: number; selected: boolean; muted?: boolean; onClick: () => void }) {
    return (
        <button
            type="button"
            role="option"
            aria-selected={selected}
            className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm transition hover:bg-slate-50", selected && "bg-sky-50")}
            onClick={onClick}
        >
            <Check className={cn("h-4 w-4 shrink-0 text-sky-600", !selected && "invisible")} />
            <span className={cn("flex-1 truncate", muted ? "italic text-slate-500" : "text-slate-700")}>{label}</span>
            <span className="text-xs font-semibold text-slate-400">{total.toLocaleString("pt-BR")}</span>
        </button>
    );
}
