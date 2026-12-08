import http from "k6/http";
import { check } from "k6";

export const options = {
  vus: 20,
  duration: "15s",
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<500"],
  },
};

const BASE_URL = __ENV.BASE_URL || "http://host.docker.internal:3000";

export default function () {
  const resCategories = http.get(`${BASE_URL}/api/v1/categories`);
  check(resCategories, {
    "categories 200": (r) => r.status === 200,
  });

  const resSummary = http.get(`${BASE_URL}/api/v1/public/summary`);
  check(resSummary, {
    "summary 200": (r) => r.status === 200,
  });

  const resIncidents = http.get(`${BASE_URL}/api/v1/public/incidents?limit=20`);
  check(resIncidents, {
    "incidents 200": (r) => r.status === 200,
  });

  const resNearby = http.get(
    `${BASE_URL}/api/v1/public/incidents/nearby?lat=-5.39714&lng=105.26679&category=road_damage&radius_m=50`
  );
  check(resNearby, {
    "nearby 200": (r) => r.status === 200,
  });
}
