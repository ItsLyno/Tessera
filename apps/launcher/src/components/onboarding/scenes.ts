import city from "../../assets/background.webp";
import type { StepId } from "./flow";

const ARRIVAL = "waves";
const TOUR = city;
const HOME = city;

export function sceneOf(step: StepId): string {
  switch (step) {
    case "welcome":
    case "game":
    case "mode":
    case "build":
      return ARRIVAL;
    case "almost":
    case "done":
      return HOME;
    default:
      return TOUR;
  }
}
