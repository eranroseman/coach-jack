/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as actionMatches from "../actionMatches.js";
import type * as actionTools from "../actionTools.js";
import type * as activities from "../activities.js";
import type * as auth from "../auth.js";
import type * as coach from "../coach.js";
import type * as coachEvidenceTables from "../coachEvidenceTables.js";
import type * as coachEvidenceTypes from "../coachEvidenceTypes.js";
import type * as coachPrompts from "../coachPrompts.js";
import type * as coachToolEvidence from "../coachToolEvidence.js";
import type * as coachTurns from "../coachTurns.js";
import type * as coachingFacts from "../coachingFacts.js";
import type * as crons from "../crons.js";
import type * as domain_actions from "../domain/actions.js";
import type * as domain_activityLimits from "../domain/activityLimits.js";
import type * as domain_calendar from "../domain/calendar.js";
import type * as domain_coachPrompt from "../domain/coachPrompt.js";
import type * as domain_isoCalendar from "../domain/isoCalendar.js";
import type * as domain_library from "../domain/library.js";
import type * as domain_outcomes from "../domain/outcomes.js";
import type * as domain_weeklyCounts from "../domain/weeklyCounts.js";
import type * as goals from "../goals.js";
import type * as http from "../http.js";
import type * as inviteCodes from "../inviteCodes.js";
import type * as lifestyleReviews from "../lifestyleReviews.js";
import type * as phone from "../phone.js";
import type * as pilot from "../pilot.js";
import type * as planChanges from "../planChanges.js";
import type * as planDeclines from "../planDeclines.js";
import type * as proposals from "../proposals.js";
import type * as records from "../records.js";
import type * as reflections from "../reflections.js";
import type * as reminderDelivery from "../reminderDelivery.js";
import type * as reminderSchedule from "../reminderSchedule.js";
import type * as reminders from "../reminders.js";
import type * as routines from "../routines.js";
import type * as turnAccess from "../turnAccess.js";
import type * as weekFixtures from "../weekFixtures.js";
import type * as weekly from "../weekly.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  actionMatches: typeof actionMatches;
  actionTools: typeof actionTools;
  activities: typeof activities;
  auth: typeof auth;
  coach: typeof coach;
  coachEvidenceTables: typeof coachEvidenceTables;
  coachEvidenceTypes: typeof coachEvidenceTypes;
  coachPrompts: typeof coachPrompts;
  coachToolEvidence: typeof coachToolEvidence;
  coachTurns: typeof coachTurns;
  coachingFacts: typeof coachingFacts;
  crons: typeof crons;
  "domain/actions": typeof domain_actions;
  "domain/activityLimits": typeof domain_activityLimits;
  "domain/calendar": typeof domain_calendar;
  "domain/coachPrompt": typeof domain_coachPrompt;
  "domain/isoCalendar": typeof domain_isoCalendar;
  "domain/library": typeof domain_library;
  "domain/outcomes": typeof domain_outcomes;
  "domain/weeklyCounts": typeof domain_weeklyCounts;
  goals: typeof goals;
  http: typeof http;
  inviteCodes: typeof inviteCodes;
  lifestyleReviews: typeof lifestyleReviews;
  phone: typeof phone;
  pilot: typeof pilot;
  planChanges: typeof planChanges;
  planDeclines: typeof planDeclines;
  proposals: typeof proposals;
  records: typeof records;
  reflections: typeof reflections;
  reminderDelivery: typeof reminderDelivery;
  reminderSchedule: typeof reminderSchedule;
  reminders: typeof reminders;
  routines: typeof routines;
  turnAccess: typeof turnAccess;
  weekFixtures: typeof weekFixtures;
  weekly: typeof weekly;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  auth: import("@convex-dev/auth/_generated/component.js").ComponentApi<"auth">;
  authGoogle: import("@convex-dev/auth/components/google/_generated/component.js").ComponentApi<"authGoogle">;
  authPassword: import("@convex-dev/auth/components/password/_generated/component.js").ComponentApi<"authPassword">;
  authUsername: import("@convex-dev/auth/components/username/_generated/component.js").ComponentApi<"authUsername">;
  staticHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"staticHosting">;
};
