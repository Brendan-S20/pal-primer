import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { getMapHome } from "@/lib/visits.functions";
import { homeAreaPoints } from "@/lib/maps/home-area";
import type { LatLng } from "@/lib/maps/types";

/** The business's own area, for a map with no pins on it (#1076). Empty until
 *  known, or when the business has no address, zones or tech starts. */
export function useMapHome(): LatLng[] {
  const fn = useServerFn(getMapHome);
  const { data } = useQuery({
    queryKey: ["map-home"],
    queryFn: () => fn(),
    staleTime: 5 * 60_000,
  });
  return useMemo(() => homeAreaPoints(data), [data]);
}
