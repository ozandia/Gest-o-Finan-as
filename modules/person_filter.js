/**
 * Filtro de pessoa compartilhado (Visão Geral, Investimentos):
 * 'all' = Ambas (soma das duas), 'Ozi' ou 'Ju' = só o que é daquela pessoa.
 */
export const VIEW_PERSON_KEY = 'gestao_fin_dash_person_v1';

export function getViewPerson() {
  const v = localStorage.getItem(VIEW_PERSON_KEY);
  return v === 'Ozi' || v === 'Ju' ? v : 'all';
}

export function setViewPerson(value) {
  localStorage.setItem(VIEW_PERSON_KEY, value === 'Ozi' || value === 'Ju' ? value : 'all');
}

export function matchesViewPerson(person, view = getViewPerson()) {
  return view === 'all' || person === view;
}
