import { latestEnrollment } from "../lib/enrollment.ts";

export const onRequest = latestEnrollment(true);
