import http from "k6/http";
import { check } from "k6";

export const options = {
  scenarios: {
    nearby_reads: {
      executor: "constant-vus",
      vus: 10,
      duration: "10s",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<500"],
  },
};

export default function () {
  const res = http.get(
    "http://host.docker.internal:3000/api/v1/public/incidents/nearby?lat=-5.4000&lng=105.2500&category=road_damage&radius_m=50"
  );
  check(res, {
    "status is 200": (r) => r.status === 200,
    "has data array": (r) => r.json("data") !== undefined,
  });
}
