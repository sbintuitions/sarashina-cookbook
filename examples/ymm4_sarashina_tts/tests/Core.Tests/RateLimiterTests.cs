using MovieMakerTts.Core;

namespace Core.Tests;

public class RateLimiterTests
{
    static RateLimiter Make(FakeClock c, int max = 6, int windowSec = 60, int maxWaitSec = 90)
        => new(max, TimeSpan.FromSeconds(windowSec), TimeSpan.FromSeconds(maxWaitSec), c.Get, c.Delay);

    [Fact]
    public async Task First_requests_up_to_the_limit_do_not_wait()
    {
        var c = new FakeClock();
        var l = Make(c);
        for (var i = 0; i < 6; i++) await l.AcquireAsync();
        Assert.Empty(c.Delays);
    }

    [Fact]
    public async Task Request_over_the_limit_waits_for_the_oldest_to_leave_the_window()
    {
        var c = new FakeClock();
        var l = Make(c);
        for (var i = 0; i < 6; i++) { await l.AcquireAsync(); c.Advance(TimeSpan.FromSeconds(1)); }   // 0〜5 秒
        await l.AcquireAsync();                                                                            // 6 秒時点。最古の 0 秒が出るのは 60 秒
        Assert.Single(c.Delays);
        Assert.Equal(54, c.Delays[0].TotalSeconds, 3);
    }

    [Fact]
    public async Task Gives_up_when_the_wait_exceeds_the_budget()
    {
        var c = new FakeClock();
        var l = Make(c, maxWaitSec: 30);
        for (var i = 0; i < 6; i++) await l.AcquireAsync();
        var e = await Assert.ThrowsAsync<SarashinaException>(() => l.AcquireAsync());   // 次の枠まで 60 秒 > 30 秒
        Assert.Equal(SarashinaErrorKind.RateLimited, e.Kind);
        Assert.NotNull(e.RetryAfter);
        Assert.Contains("60", e.Message);
        Assert.Empty(c.Delays);
    }

    [Fact]
    public async Task NotifyRateLimited_blocks_until_the_server_given_time()
    {
        var c = new FakeClock();
        var l = Make(c);
        l.NotifyRateLimited(TimeSpan.FromSeconds(12));
        await l.AcquireAsync();
        Assert.Equal(12, c.Delays.Sum(d => d.TotalSeconds), 3);
    }

    [Fact]
    public async Task Slots_free_up_as_time_passes()
    {
        var c = new FakeClock();
        var l = Make(c);
        for (var i = 0; i < 6; i++) await l.AcquireAsync();
        c.Advance(TimeSpan.FromSeconds(61));
        for (var i = 0; i < 6; i++) await l.AcquireAsync();
        Assert.Empty(c.Delays);
    }
}
