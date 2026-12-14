export function calculateAge(dateOfBirth: string, today: Date): number | null {
  const parts = dateOfBirth.split("-");
  if (
    parts.length !== 3 ||
    parts[0].length !== 4 ||
    parts[1].length !== 2 ||
    parts[2].length !== 2
  ) {
    return null;
  }
  const [year, month, day] = parts.map((part) => Number(part));
  if ([year, month, day].some((value) => !Number.isInteger(value))) return null;
  let age = today.getFullYear() - year;
  const beforeBirthday =
    today.getMonth() + 1 < month ||
    (today.getMonth() + 1 === month && today.getDate() < day);
  if (beforeBirthday) age -= 1;
  return age;
}

export function formatCurrentAge(
  dateOfBirth: string | null,
  today: Date = new Date(),
): string | null {
  if (!dateOfBirth) return null;
  const age = calculateAge(dateOfBirth, today);
  if (age === null) return null;
  return `Age ${age}`;
}

export function minimumAgeLabel(minimumAge: number | null): string {
  return minimumAge === null ? "No minimum age" : `Minimum age ${minimumAge}`;
}
