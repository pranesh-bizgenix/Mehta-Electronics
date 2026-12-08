interface ImportedCompany { id: string; has_active_import?: boolean }

/** Prefer the current imported source after an archive, preserving an explicit switch. */
export function chooseImportedCompany(companies: ImportedCompany[], currentId: string | null, explicitSelection = false): string | null {
  const current = companies.find(company => company.id === currentId);
  if (current && (explicitSelection || current.has_active_import !== false)) return current.id;
  return companies.find(company => company.has_active_import === true)?.id ?? current?.id ?? companies[0]?.id ?? null;
}
