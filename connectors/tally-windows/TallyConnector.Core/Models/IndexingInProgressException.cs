namespace TallyConnector.Core.Models;

/// <summary>A committed import remains pending; retain its package for the next cycle.</summary>
public sealed class IndexingInProgressException(ConnectorConfiguration configuration)
    : Exception("CRM indexing is still progressing. The retained package will resume next cycle.")
{
    public ConnectorConfiguration Configuration { get; } = configuration;
}
