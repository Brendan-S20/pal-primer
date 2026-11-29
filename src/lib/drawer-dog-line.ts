import { humanizeEnum } from "@/lib/humanize";

/** A stored breed or size, or null when there is none. Rows can hold the
 *  word "unknown" itself, which says no more than a blank (#1011). */
function known(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text && text.toLowerCase() !== "unknown" ? text : null;
}

/** The line under a dog's name in the visit drawer. Every part names what it
 *  is about: a bare "Unknown" read as the dog's size or breed (#1011). */
export function drawerDogLine(dog: {
  breed?: string | null;
  weight_class?: string | null;
  temperament?: string | null;
}): string {
  const temperament =
    dog.temperament === "unknown"
      ? "Temperament unknown"
      : dog.temperament && humanizeEnum(dog.temperament);
  return [
    known(dog.breed) ?? "Breed not set",
    known(dog.weight_class) ?? "Size not set",
    temperament,
  ]
    .filter(Boolean)
    .join(" · ");
}
