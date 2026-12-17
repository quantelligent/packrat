// formats timestamps for server-rendered Mustache templates so <time data-local datetime="..."> renders a readable UTC
// fallback immediately and localizes to the viewer's time zone in the browser.

// =====================================================================================================================
// a timestamp ready for Mustache rendering inside <time data-local datetime="{{iso}}">{{display}}</time>.
export type TimeView = {
    iso: string;
    display: string;
};

// =====================================================================================================================
// format a nullable Date into a TimeView, or null when absent.
export function formatTime(date: Date | null): TimeView | null {
    let result: TimeView | null = null;
    if (date !== null) {
        const iso: string = date.toISOString();
        result = {
            iso,
            display: iso.slice(0, 16).replace("T", " ") + " UTC",
        };
    }
    return result;
}
