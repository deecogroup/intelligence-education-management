import { describe, expect, it } from "vitest";
import { DEFAULT_VND_ROUNDING } from "@/lib/money/round-core";
import { renewalOffer, type RenewalOfferInputs, type RenewalOfferPromotion } from "./offer";

const early = (over: Partial<RenewalOfferPromotion> = {}): RenewalOfferPromotion => ({
  promotionId: "p-early",
  name: "Gia hạn sớm (mẫu)",
  kind: "early_renewal",
  discountType: "amount",
  percentBp: null,
  amountVnd: 150_000,
  combinable: true,
  validFrom: "2026-01-01",
  validTo: null,
  usageLimit: null,
  timesUsed: 0,
  renewalWindowDays: 20,
  ...over,
});
const sibling = (over: Partial<RenewalOfferPromotion> = {}): RenewalOfferPromotion =>
  early({ promotionId: "p-sib", name: "Anh chị em (mẫu)", kind: "sibling", amountVnd: null, discountType: "percent", percentBp: 1000, renewalWindowDays: null, ...over });

const inputs = (over: Partial<RenewalOfferInputs> = {}): RenewalOfferInputs => ({
  renewalId: "r1",
  renewalStatus: "due",
  branchId: "b1",
  studentId: "s1",
  enrolmentId: "e1",
  asOf: "2026-12-12",
  currentCourseId: "c1",
  endsOn: "2026-12-26",
  endsOnEstimated: false,
  sessionsLeft: null,
  offerCourseId: "c2",
  offerCourseName: "Khóa mẫu 2",
  listPriceVnd: 5_000_000,
  siblingEnrolmentId: null,
  siblingStudentId: null,
  conditionEnrolmentId: "e1",
  conditionEndsOn: "2026-12-26",
  conditionOpenFrom: null,
  promotions: [early()],
  ...over,
});
const offer = (i: RenewalOfferInputs) => renewalOffer(i, DEFAULT_VND_ROUNDING);

describe("renewalOffer (#128; defaults rows 340-341)", () => {
  it("cannot price a course without a list price", () => {
    expect(offer(inputs({ listPriceVnd: null, promotions: [] }))).toBeNull();
  });

  it("is the list price without promotions, with no offer dates", () => {
    expect(offer(inputs({ promotions: [] }))).toEqual({
      offerCourseId: "c2",
      offerCourseName: "Khóa mẫu 2",
      amountVnd: 5_000_000,
      listPriceVnd: 5_000_000,
      offerFrom: null,
      offerTo: null,
      opensLater: false,
    });
  });

  it("open by the lessons left (#638): valid from today, although the promotion's days start later", () => {
    const i = inputs({ asOf: "2026-12-01", conditionOpenFrom: "2026-12-01" });
    expect(offer(i)).toMatchObject({ amountVnd: 4_850_000, offerFrom: "2026-12-01", offerTo: "2026-12-26", opensLater: false });
  });

  it("applies the early price inside the window: valid from today to the last day", () => {
    // The window (20 days) opened on 06/12; today is 12/12.
    expect(offer(inputs())).toMatchObject({ amountVnd: 4_850_000, offerFrom: "2026-12-12", offerTo: "2026-12-26", opensLater: false });
  });

  it("shows the early price before the window opens, valid from the day it opens", () => {
    // The window (10 days) opens on 16/12; today is 12/12: the price is judged on the last day.
    const o = offer(inputs({ promotions: [early({ renewalWindowDays: 10 })] }));
    expect(o).toMatchObject({ amountVnd: 4_850_000, offerFrom: "2026-12-16", offerTo: "2026-12-26", opensLater: true });
  });

  it("judges on today after the last day: the plain price", () => {
    const o = offer(inputs({ asOf: "2026-12-28" }));
    expect(o).toMatchObject({ amountVnd: 5_000_000, offerFrom: null, offerTo: null });
  });

  it("on the last day itself the early price still holds", () => {
    expect(offer(inputs({ asOf: "2026-12-26" }))).toMatchObject({ amountVnd: 4_850_000, offerFrom: "2026-12-26", offerTo: "2026-12-26" });
  });

  it("without a current enrolment to judge on, the early offer does not apply", () => {
    expect(offer(inputs({ conditionEnrolmentId: null, conditionEndsOn: null }))).toMatchObject({ amountVnd: 5_000_000, offerFrom: null });
  });

  it("adds a sibling discount when combinable, with no offer dates and never a name", () => {
    const o = offer(inputs({ siblingEnrolmentId: "e9", siblingStudentId: "s9", promotions: [sibling(), early()] }));
    // 10% of 5.000.000 = 500.000 first, then 150.000.
    expect(o).toMatchObject({ amountVnd: 4_350_000, offerFrom: "2026-12-12", offerTo: "2026-12-26" });
    expect(JSON.stringify(o)).not.toContain("Anh chị em");
    expect(offer(inputs({ siblingEnrolmentId: "e9", siblingStudentId: "s9", promotions: [sibling()] }))).toMatchObject({ amountVnd: 4_500_000, offerFrom: null, offerTo: null });
  });

  it("a sibling promotion without a sibling is ignored", () => {
    expect(offer(inputs({ promotions: [sibling()] }))?.amountVnd).toBe(5_000_000);
  });
});
