// BaseUrl
"https://pioneermushrooms.github.io/willamette-hydro/data/demo/" meta [IsParameterQuery=true, Type="Text", IsParameterQueryRequired=true]

// dim_date
let
    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "dim_date.csv"]), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),
    Typed = Table.TransformColumnTypes(Promoted, {{"date", type date}, {"year", Int64.Type}, {"month", Int64.Type}, {"month_name", type text}, {"year_month", type text}, {"water_year", Int64.Type}, {"operating_season", type text}, {"season_order", Int64.Type}, {"wet_season", type text}, {"storage_year_designation", type text}}, "en-US")
in
    Typed

// dim_location
let
    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "dim_location.csv"]), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),
    Typed = Table.TransformColumnTypes(Promoted, {{"location_id", type text}, {"name", type text}, {"location_type", type text}, {"subbasin", type text}, {"role", type text}, {"action_cfs", type number}, {"minor_cfs", type number}, {"sort_order", Int64.Type}}, "en-US")
in
    Typed

// dim_source
let
    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "dim_source.csv"]), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),
    Typed = Table.TransformColumnTypes(Promoted, {{"source_id", type text}, {"source_name", type text}, {"kind", type text}, {"honesty_label", type text}, {"description", type text}}, "en-US")
in
    Typed

// dim_metric
let
    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "dim_metric.csv"]), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),
    Typed = Table.TransformColumnTypes(Promoted, {{"metric_id", type text}, {"metric_name", type text}, {"unit", type text}, {"better", type text}, {"grain", type text}, {"evidence", type text}, {"period", type text}, {"caveat", type text}}, "en-US")
in
    Typed

// fact_scorecard
let
    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "fact_scorecard.csv"]), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),
    Typed = Table.TransformColumnTypes(Promoted, {{"window", type text}, {"location_id", type text}, {"metric_id", type text}, {"source_id", type text}, {"value", type number}, {"eligible_n", type number}}, "en-US")
in
    Typed

// fact_schedule_daily
let
    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "fact_schedule_daily.csv"]), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),
    Typed = Table.TransformColumnTypes(Promoted, {{"date", type date}, {"location_id", type text}, {"source_id", type text}, {"release_cfs", type number}, {"min_flow_cfs", type number}, {"min_applies", Int64.Type}, {"min_met", Int64.Type}, {"shortfall_cfs", type number}}, "en-US")
in
    Typed

// fact_pool_target_daily
let
    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "fact_pool_target_daily.csv"]), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),
    Typed = Table.TransformColumnTypes(Promoted, {{"date", type date}, {"location_id", type text}, {"source_id", type text}, {"pool_ft", type number}, {"target_ft", type number}, {"target_low_ft", type number}, {"target_high_ft", type number}, {"rule_curve_ft", type number}, {"target_basis", type text}, {"miss_ft", type number}, {"above_target", Int64.Type}}, "en-US")
in
    Typed

// fact_flood_days_yearly
let
    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "fact_flood_days_yearly.csv"]), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),
    Typed = Table.TransformColumnTypes(Promoted, {{"year", Int64.Type}, {"location_id", type text}, {"source_id", type text}, {"action_days", type number}, {"minor_days", type number}, {"peak_cfs", type number}, {"days", type number}}, "en-US")
in
    Typed

// fact_forecast_skill
let
    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "fact_forecast_skill.csv"]), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),
    Typed = Table.TransformColumnTypes(Promoted, {{"forecast_of", type text}, {"location_id", type text}, {"lead_h", Int64.Type}, {"conditions", type text}, {"source_id", type text}, {"n", type number}, {"mae", type number}, {"bias_ratio", type number}, {"mape", type number}, {"window", type text}}, "en-US")
in
    Typed

// fact_alert_events
let
    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "fact_alert_events.csv"]), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),
    Typed = Table.TransformColumnTypes(Promoted, {{"alert_id", type text}, {"location_id", type text}, {"date", type date}, {"issued_pt", type text}, {"direction", type text}, {"confirmed", Int64.Type}, {"crossed_pt", type text}, {"lead_h", type number}, {"source_id", type text}}, "en-US")
in
    Typed

// fact_pool_crossings
let
    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "fact_pool_crossings.csv"]), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),
    Typed = Table.TransformColumnTypes(Promoted, {{"crossing_id", type text}, {"location_id", type text}, {"date", type date}, {"crossed_pt", type text}, {"direction", type text}, {"warned", Int64.Type}, {"lead_h", type number}}, "en-US")
in
    Typed

// dim_feature
let
    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "dim_feature.csv"]), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),
    Typed = Table.TransformColumnTypes(Promoted, {{"feature_id", type text}, {"feature", type text}, {"tab", type text}, {"url", type text}, {"question", type text}, {"benefit_type", type text}, {"replaces", type text}, {"has_outcome_metric", Int64.Type}, {"sort_order", Int64.Type}}, "en-US")
in
    Typed

// fact_feature_metrics
let
    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "fact_feature_metrics.csv"]), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),
    Typed = Table.TransformColumnTypes(Promoted, {{"feature_id", type text}, {"metric", type text}, {"value", type number}, {"baseline", type number}, {"baseline_label", type text}, {"unit", type text}, {"better", type text}, {"kind", type text}, {"period", type text}, {"evidence", type text}, {"note", type text}}, "en-US")
in
    Typed

// fact_alert_noise
let
    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "fact_alert_noise.csv"]), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),
    Typed = Table.TransformColumnTypes(Promoted, {{"location_id", type text}, {"alert_type", type text}, {"threshold", type text}, {"per_month", type number}, {"current_setting", Int64.Type}, {"type_enabled", Int64.Type}}, "en-US")
in
    Typed
